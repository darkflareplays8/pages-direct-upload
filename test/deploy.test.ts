import { describe, expect, it } from "vitest";
import { CloudflareApiError, DeploymentInFlightError, deployFiles } from "../src/index";
import { hashAsset } from "../src/assets";
import { baseOptions, createMockApi, failure, success } from "./helpers";

const PROJECT = "/accounts/acc/pages/projects/proj";

describe("deployFiles", () => {
  it("runs the full flow in order with the right auth", async () => {
    const api = createMockApi();
    const result = await deployFiles(
      { "index.html": "<h1>hi</h1>", "app.js": "console.log(1)" },
      { ...baseOptions, fetch: api.fetch, branch: "main" }
    );

    expect(api.calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      `GET ${PROJECT}/upload-token`,
      "POST /pages/assets/check-missing",
      "POST /pages/assets/upload",
      "POST /pages/assets/upsert-hashes",
      `POST ${PROJECT}/deployments`,
    ]);

    const [token, check, upload, upsert, deploy] = api.calls;
    expect(token!.headers.authorization).toBe("Bearer api-token");
    expect(deploy!.headers.authorization).toBe("Bearer api-token");
    for (const call of [check!, upload!, upsert!]) {
      expect(call.headers.authorization).toMatch(/^Bearer [^.]+\.[^.]+\.signature$/);
      expect(call.headers.authorization).not.toBe("Bearer api-token");
    }

    const htmlHash = hashAsset("<h1>hi</h1>", "html");
    const jsHash = hashAsset("console.log(1)", "js");
    expect(check!.body).toEqual({ hashes: [htmlHash, jsHash] });
    expect(upload!.body).toEqual([
      { key: htmlHash, value: btoa("<h1>hi</h1>"), metadata: { contentType: "text/html" }, base64: true },
      { key: jsHash, value: btoa("console.log(1)"), metadata: { contentType: "text/javascript" }, base64: true },
    ]);
    expect(upsert!.body).toEqual({ hashes: [htmlHash, jsHash] });

    expect(JSON.parse(deploy!.form!.get("manifest") as string)).toEqual({
      "/index.html": htmlHash,
      "/app.js": jsHash,
    });
    expect(deploy!.form!.get("branch")).toBe("main");

    expect(result).toMatchObject({
      id: "00000000-0000-4000-8000-000000000001",
      url: "https://00000000.test-project.pages.dev",
      environment: "preview",
      aliases: [],
      fileCount: 2,
      uploaded: 2,
      skipped: 0,
      hashesUpserted: true,
    });
  });

  it("only uploads assets the server reports missing", async () => {
    const present = new Set([hashAsset("keep", "txt")]);
    const api = createMockApi({ present });
    const result = await deployFiles({ "a.txt": "keep", "b.txt": "new" }, { ...baseOptions, fetch: api.fetch });
    const upload = api.callsTo("/pages/assets/upload");
    expect(upload).toHaveLength(1);
    expect((upload[0]!.body as { key: string }[]).map((item) => item.key)).toEqual([hashAsset("new", "txt")]);
    expect(result.uploaded).toBe(1);
    expect(result.skipped).toBe(1);
  });

  it("uploads nothing when every asset already exists", async () => {
    const api = createMockApi({ present: new Set([hashAsset("x", "txt")]) });
    await deployFiles({ "a.txt": "x" }, { ...baseOptions, fetch: api.fetch });
    expect(api.callsTo("/pages/assets/upload")).toHaveLength(0);
    expect(api.callsTo("/deployments")).toHaveLength(1);
  });

  it("uploads identical content once but lists every path in the manifest", async () => {
    const api = createMockApi();
    await deployFiles({ "a.txt": "same", "b.txt": "same" }, { ...baseOptions, fetch: api.fetch });
    const upload = api.callsTo("/pages/assets/upload");
    expect((upload[0]!.body as unknown[]).length).toBe(1);
    const manifest = JSON.parse(api.callsTo("/deployments")[0]!.form!.get("manifest") as string);
    expect(Object.keys(manifest)).toEqual(["/a.txt", "/b.txt"]);
  });

  it("splits uploads into batches by character budget", async () => {
    const api = createMockApi();
    const files = { "a.txt": "a".repeat(60), "b.txt": "b".repeat(60), "c.txt": "c".repeat(60) };
    await deployFiles(files, { ...baseOptions, fetch: api.fetch, maxBatchChars: 100, concurrency: 1 });
    const batches = api.callsTo("/pages/assets/upload").map((call) => (call.body as unknown[]).length);
    expect(batches).toEqual([1, 1, 1]);
  });

  it("reports upload progress", async () => {
    const api = createMockApi({ present: new Set([hashAsset("old", "txt")]) });
    const progress: [number, number][] = [];
    await deployFiles(
      { "a.txt": "old", "b.txt": "b".repeat(50), "c.txt": "c".repeat(50) },
      { ...baseOptions, fetch: api.fetch, maxBatchChars: 60, concurrency: 1, onProgress: (done, total) => progress.push([done, total]) }
    );
    expect(progress).toEqual([[2, 3], [3, 3]]);
  });

  it("skips check-missing when skipCaching is set", async () => {
    const api = createMockApi({ present: new Set([hashAsset("x", "txt")]) });
    const result = await deployFiles({ "a.txt": "x" }, { ...baseOptions, fetch: api.fetch, skipCaching: true });
    expect(api.callsTo("/pages/assets/check-missing")).toHaveLength(0);
    expect(api.callsTo("/pages/assets/upload")).toHaveLength(1);
    expect(result.skipped).toBe(0);
  });

  it("sends _headers and _redirects as form parts, not manifest entries", async () => {
    const api = createMockApi();
    await deployFiles(
      { "index.html": "x", _headers: "/*\n  X-Test: 1\n", "_redirects": "/old /new 302\n" },
      { ...baseOptions, fetch: api.fetch }
    );
    const form = api.callsTo("/deployments")[0]!.form!;
    expect(Object.keys(JSON.parse(form.get("manifest") as string))).toEqual(["/index.html"]);
    expect(await (form.get("_headers") as Blob).text()).toBe("/*\n  X-Test: 1\n");
    expect(await (form.get("_redirects") as Blob).text()).toBe("/old /new 302\n");
  });

  it("sends commit metadata and truncates long commit messages", async () => {
    const api = createMockApi();
    await deployFiles(
      { "a.txt": "x" },
      { ...baseOptions, fetch: api.fetch, commitMessage: "m".repeat(500), commitHash: "abc123", commitDirty: true }
    );
    const form = api.callsTo("/deployments")[0]!.form!;
    expect((form.get("commit_message") as string).length).toBe(384);
    expect(form.get("commit_hash")).toBe("abc123");
    expect(form.get("commit_dirty")).toBe("true");
    expect(form.has("branch")).toBe(false);
  });

  it("treats an upsert-hashes failure as non-fatal", async () => {
    const api = createMockApi();
    api.overrides.push((call) => (call.path === "/pages/assets/upsert-hashes" ? failure(400, 1234) : undefined));
    const result = await deployFiles({ "a.txt": "x" }, { ...baseOptions, fetch: api.fetch });
    expect(result.hashesUpserted).toBe(false);
    expect(api.callsTo("/deployments")).toHaveLength(1);
  });

  it("refreshes the upload token and retries on the expired-token error code", async () => {
    const api = createMockApi();
    let failed = false;
    api.overrides.push((call) => {
      if (call.path === "/pages/assets/upload" && !failed) {
        failed = true;
        return failure(401, 8000013, "jwt expired");
      }
      return undefined;
    });
    await deployFiles({ "a.txt": "x" }, { ...baseOptions, fetch: api.fetch });
    const tokens = api.callsTo("/upload-token");
    expect(tokens).toHaveLength(2);
    const uploads = api.callsTo("/pages/assets/upload");
    expect(uploads).toHaveLength(2);
    expect(uploads[0]!.headers.authorization).not.toBe(uploads[1]!.headers.authorization);
  });

  it("refreshes a token that is about to expire before using it", async () => {
    const api = createMockApi({ jwtTtl: 30 });
    await deployFiles({ "a.txt": "x" }, { ...baseOptions, fetch: api.fetch });
    expect(api.callsTo("/upload-token").length).toBeGreaterThan(1);
  });

  it("retries transient server errors", async () => {
    const api = createMockApi();
    let remaining = 2;
    api.overrides.push((call) => {
      if (call.path === "/pages/assets/check-missing" && remaining > 0) {
        remaining -= 1;
        return failure(502);
      }
      return undefined;
    });
    await deployFiles({ "a.txt": "x" }, { ...baseOptions, fetch: api.fetch });
    expect(api.callsTo("/pages/assets/check-missing")).toHaveLength(3);
  });

  it("retries network errors", async () => {
    const api = createMockApi();
    let failed = false;
    const flaky = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!failed && String(input).endsWith("/upload-token")) {
        failed = true;
        throw new TypeError("fetch failed");
      }
      return api.fetch(input, init);
    }) as typeof fetch;
    await deployFiles({ "a.txt": "x" }, { ...baseOptions, fetch: flaky });
    expect(api.callsTo("/upload-token")).toHaveLength(1);
  });

  it("gives up after the configured number of retries", async () => {
    const api = createMockApi();
    api.overrides.push((call) => (call.path === "/pages/assets/check-missing" ? failure(503) : undefined));
    await expect(deployFiles({ "a.txt": "x" }, { ...baseOptions, fetch: api.fetch, retries: 2 })).rejects.toBeInstanceOf(
      CloudflareApiError
    );
    expect(api.callsTo("/pages/assets/check-missing")).toHaveLength(3);
  });

  it("does not retry client errors and exposes status and code", async () => {
    const api = createMockApi();
    api.overrides.push((call) => (call.path.endsWith("/upload-token") ? failure(403, 10000, "Authentication error") : undefined));
    const error = await deployFiles({ "a.txt": "x" }, { ...baseOptions, fetch: api.fetch }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CloudflareApiError);
    expect(error).toMatchObject({ label: "upload token", status: 403, code: 10000 });
    expect(api.callsTo("/upload-token")).toHaveLength(1);
  });

  it("retries the deployment only on the documented retryable code", async () => {
    const api = createMockApi();
    let failed = false;
    api.overrides.push((call) => {
      if (call.path.endsWith("/deployments") && !failed) {
        failed = true;
        return failure(500, 8000000);
      }
      return undefined;
    });
    await deployFiles({ "a.txt": "x" }, { ...baseOptions, fetch: api.fetch });
    expect(api.callsTo("/deployments")).toHaveLength(2);
  });

  it("does not retry a deployment that failed with another server error", async () => {
    const api = createMockApi();
    api.overrides.push((call) => (call.path.endsWith("/deployments") ? failure(500, 1234) : undefined));
    await expect(deployFiles({ "a.txt": "x" }, { ...baseOptions, fetch: api.fetch })).rejects.toMatchObject({
      status: 500,
    });
    expect(api.callsTo("/deployments")).toHaveLength(1);
  });

  it("rejects a deployment over the project's file limit before uploading", async () => {
    const api = createMockApi({ maxFileCount: 1 });
    await expect(deployFiles({ "a.txt": "1", "b.txt": "2" }, { ...baseOptions, fetch: api.fetch })).rejects.toThrow(
      /exceeds/
    );
    expect(api.callsTo("/pages/assets/check-missing")).toHaveLength(0);
  });

  it("uploads everything if check-missing returns an unexpected shape", async () => {
    const api = createMockApi();
    api.overrides.push((call) => (call.path === "/pages/assets/check-missing" ? success(null) : undefined));
    const result = await deployFiles({ "a.txt": "x" }, { ...baseOptions, fetch: api.fetch });
    expect(result.uploaded).toBe(1);
  });

  it("honors an abort signal", async () => {
    const api = createMockApi();
    const controller = new AbortController();
    controller.abort();
    await expect(
      deployFiles({ "a.txt": "x" }, { ...baseOptions, fetch: api.fetch, signal: controller.signal })
    ).rejects.toBeDefined();
    expect(api.calls).toHaveLength(0);
  });

  it("supports a custom base URL", async () => {
    const api = createMockApi();
    const urls: string[] = [];
    const spy = (async (input: RequestInfo | URL, init?: RequestInit) => {
      urls.push(String(input));
      return api.fetch(input.toString().replace("https://proxy.example/cf/", "https://api.cloudflare.com/client/v4/"), init);
    }) as typeof fetch;
    await deployFiles({ "a.txt": "x" }, { ...baseOptions, fetch: spy, baseUrl: "https://proxy.example/cf/" });
    expect(urls.every((url) => url.startsWith("https://proxy.example/cf/"))).toBe(true);
  });

  it("validates options and input", async () => {
    const api = createMockApi();
    const ok = { ...baseOptions, fetch: api.fetch };
    await expect(deployFiles({ "a.txt": "x" }, { ...ok, accountId: "" })).rejects.toThrow(/accountId/);
    await expect(deployFiles({ "a.txt": "x" }, { ...ok, apiToken: "" })).rejects.toThrow(/apiToken/);
    await expect(deployFiles({ "a.txt": "x" }, { ...ok, concurrency: 0 })).rejects.toThrow(/concurrency/);
    await expect(deployFiles({}, ok)).rejects.toThrow(/No files/);
    await expect(deployFiles({ _headers: "x" }, ok)).rejects.toThrow(/No files/);
    expect(api.calls).toHaveLength(0);
  });

  it("deploys normally when skipIfInFlight is set and no deployment is running", async () => {
    const api = createMockApi({ deployments: [] });
    const result = await deployFiles({ "a.txt": "x" }, { ...baseOptions, fetch: api.fetch, skipIfInFlight: true });
    expect(api.callsTo("/deployments").map((call) => call.method)).toEqual(["GET", "POST"]);
    expect(result.id).toBe("00000000-0000-4000-8000-000000000001");
  });

  it("deploys when the latest deployment already finished", async () => {
    const finished = [
      { id: "prev-1", stages: [{ status: "success" }, { status: "success" }] },
    ];
    const api = createMockApi({ deployments: finished });
    await deployFiles({ "a.txt": "x" }, { ...baseOptions, fetch: api.fetch, skipIfInFlight: true });
    expect(api.callsTo("/deployments").map((call) => call.method)).toEqual(["GET", "POST"]);
  });

  it("deploys when the latest deployment failed or was canceled", async () => {
    for (const status of ["failure", "canceled"]) {
      const api = createMockApi({ deployments: [{ id: "prev-1", stages: [{ status }] }] });
      await deployFiles({ "a.txt": "x" }, { ...baseOptions, fetch: api.fetch, skipIfInFlight: true });
      expect(api.callsTo("/deployments").map((call) => call.method)).toEqual(["GET", "POST"]);
    }
  });

  it("throws DeploymentInFlightError instead of deploying when one is still running", async () => {
    const inFlight = [
      { id: "prev-1", stages: [{ status: "success" }, { status: "active" }, { status: "idle" }] },
    ];
    const api = createMockApi({ deployments: inFlight });
    const error = await deployFiles({ "a.txt": "x" }, { ...baseOptions, fetch: api.fetch, skipIfInFlight: true }).catch(
      (e: unknown) => e
    );
    expect(error).toBeInstanceOf(DeploymentInFlightError);
    expect(error).toMatchObject({ deploymentId: "prev-1" });
    expect(api.callsTo("/deployments")).toHaveLength(1);
    expect(api.callsTo("/upload-token")).toHaveLength(0);
    expect(api.callsTo("/pages/assets/upload")).toHaveLength(0);
  });

  it("does not check for in-flight deployments unless skipIfInFlight is set", async () => {
    const api = createMockApi({ deployments: [{ id: "prev-1", stages: [{ status: "active" }] }] });
    await deployFiles({ "a.txt": "x" }, { ...baseOptions, fetch: api.fetch });
    expect(api.callsTo("/deployments").map((call) => call.method)).toEqual(["POST"]);
  });
});
