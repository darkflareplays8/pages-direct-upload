import { apiRequest, CloudflareApiError, DEPLOY_RETRY_CODE, JWT_EXPIRED_CODE, retry } from "./api";
import type { ApiConfig } from "./api";
import { buildManifest, truncateUtf8 } from "./assets";
import { UploadAuth } from "./auth";
import { makeBatches, runPool } from "./batch";
import { decodeJwt } from "./jwt";
import type { DeployOptions, DeployResult, Files } from "./types";

const DEFAULT_BASE_URL = "https://api.cloudflare.com/client/v4";
const DEFAULT_BATCH_CHARS = 4_000_000;
const MAX_COMMIT_MESSAGE_BYTES = 384;

function requireString(name: string, value: unknown): string {
  if (typeof value !== "string" || value.length === 0) throw new TypeError(`${name} is required`);
  return value;
}

function intOption(name: string, value: number | undefined, fallback: number, min: number): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < min) throw new TypeError(`${name} must be an integer >= ${min}`);
  return value;
}

export class DeploymentInFlightError extends Error {
  readonly deploymentId: string;

  constructor(deploymentId: string) {
    super(`Deployment ${deploymentId} is still in progress for this project`);
    this.name = "DeploymentInFlightError";
    this.deploymentId = deploymentId;
  }
}

function isDeploymentInFlight(deployment: { stages?: { status?: string }[] }): boolean {
  const stages = deployment.stages;
  if (!stages || stages.length === 0) return false;
  if (stages.some((stage) => stage.status === "failure" || stage.status === "canceled")) return false;
  return !stages.every((stage) => stage.status === "success");
}

export async function deployFiles(files: Files, options: DeployOptions): Promise<DeployResult> {
  const accountId = requireString("accountId", options.accountId);
  const projectName = requireString("projectName", options.projectName);
  const apiToken = requireString("apiToken", options.apiToken);
  const maxBatchChars = intOption("maxBatchChars", options.maxBatchChars, DEFAULT_BATCH_CHARS, 1);
  const concurrency = intOption("concurrency", options.concurrency, 3, 1);
  const retries = intOption("retries", options.retries, 5, 0);
  const retryDelayMs = intOption("retryDelayMs", options.retryDelayMs, 1000, 0);

  const prepared = buildManifest(files, options.contentTypes);
  const fileCount = Object.keys(prepared.manifest).length;
  if (fileCount === 0) throw new Error("No files to deploy");

  const config: ApiConfig = {
    baseUrl: (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, ""),
    fetch: options.fetch ?? ((input, init) => fetch(input, init)),
    retries,
    retryDelayMs,
    signal: options.signal,
  };
  const projectPath = `/accounts/${encodeURIComponent(accountId)}/pages/projects/${encodeURIComponent(projectName)}`;
  const apiHeaders = { Authorization: `Bearer ${apiToken}` };

  if (options.skipIfInFlight) {
    const deployments = await retry(config, () =>
      apiRequest<{ id?: string; stages?: { status?: string }[] }[] | undefined>(
        config,
        "list deployments",
        `${projectPath}/deployments?per_page=1`,
        { headers: apiHeaders }
      )
    );
    const current = deployments?.[0];
    if (current?.id && isDeploymentInFlight(current)) {
      throw new DeploymentInFlightError(current.id);
    }
  }

  const auth = new UploadAuth(async () => {
    const result = await retry(config, () =>
      apiRequest<{ jwt?: string } | undefined>(config, "upload token", `${projectPath}/upload-token`, {
        headers: apiHeaders,
      })
    );
    if (!result?.jwt) throw new Error("Upload token response did not include a jwt");
    return result.jwt;
  });

  const jwtCall = <T>(label: string, path: string, body: unknown): Promise<T> => {
    let used: string | undefined;
    return retry(
      config,
      async () => {
        used = await auth.get();
        return apiRequest<T>(config, label, path, {
          method: "POST",
          headers: { Authorization: `Bearer ${used}`, "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
      },
      {
        recover: async (error) => {
          if (error instanceof CloudflareApiError && error.code === JWT_EXPIRED_CODE) {
            await auth.refreshIfStale(used);
            return true;
          }
          return false;
        },
      }
    );
  };

  const claims = decodeJwt(await auth.get());
  if (typeof claims.max_file_count_allowed === "number" && fileCount > claims.max_file_count_allowed) {
    throw new Error(
      `Deployment has ${fileCount} files, which exceeds the project's limit of ${claims.max_file_count_allowed}`
    );
  }

  const hashes = [...prepared.assets.keys()];
  let missing = hashes;
  if (!options.skipCaching) {
    const result = await jwtCall<unknown>("check missing", "/pages/assets/check-missing", { hashes });
    if (Array.isArray(result)) {
      missing = result.filter((hash): hash is string => typeof hash === "string" && prepared.assets.has(hash));
    }
  }

  const batches = makeBatches(missing, prepared.assets, maxBatchChars);
  let done = hashes.length - missing.length;
  await runPool(
    batches.map((batch) => async () => {
      const payload = batch.map((hash) => {
        const asset = prepared.assets.get(hash)!;
        return { key: hash, value: asset.base64, metadata: { contentType: asset.contentType }, base64: true };
      });
      await jwtCall("asset upload", "/pages/assets/upload", payload);
      done += batch.length;
      options.onProgress?.(done, hashes.length);
    }),
    concurrency
  );

  let hashesUpserted = true;
  try {
    await jwtCall("upsert hashes", "/pages/assets/upsert-hashes", { hashes });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    hashesUpserted = false;
  }

  const form = new FormData();
  form.append("manifest", JSON.stringify(prepared.manifest));
  if (options.branch) form.append("branch", options.branch);
  if (options.commitMessage) {
    form.append("commit_message", truncateUtf8(options.commitMessage, MAX_COMMIT_MESSAGE_BYTES));
  }
  if (options.commitHash) form.append("commit_hash", options.commitHash);
  if (options.commitDirty !== undefined) form.append("commit_dirty", String(options.commitDirty));
  if (prepared.headers !== undefined) form.append("_headers", new Blob([prepared.headers]), "_headers");
  if (prepared.redirects !== undefined) form.append("_redirects", new Blob([prepared.redirects]), "_redirects");

  const deployment = await retry(
    { ...config, retries: Math.min(retries, 3) },
    () =>
      apiRequest<{ id?: string; url?: string; environment?: string; aliases?: string[] | null } | undefined>(
        config,
        "deployment",
        `${projectPath}/deployments`,
        { method: "POST", headers: apiHeaders, body: form }
      ),
    { retryable: (error) => error instanceof CloudflareApiError && error.code === DEPLOY_RETRY_CODE }
  );
  if (!deployment || typeof deployment.id !== "string") {
    throw new Error("Deployment response did not include an id");
  }

  return {
    id: deployment.id,
    url: deployment.url ?? "",
    environment: deployment.environment ?? "",
    aliases: deployment.aliases ?? [],
    fileCount,
    uploaded: missing.length,
    skipped: hashes.length - missing.length,
    hashesUpserted,
    raw: deployment,
  };
}
