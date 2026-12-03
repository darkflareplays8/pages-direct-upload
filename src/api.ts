export class CloudflareApiError extends Error {
  readonly label: string;
  readonly status: number;
  readonly code: number | undefined;
  readonly body: string;

  constructor(label: string, status: number, body: string, code?: number) {
    super(`${label} failed (${status}): ${body.slice(0, 300)}`);
    this.name = "CloudflareApiError";
    this.label = label;
    this.status = status;
    this.body = body;
    this.code = code;
  }
}

export interface ApiConfig {
  baseUrl: string;
  fetch: typeof fetch;
  retries: number;
  retryDelayMs: number;
  signal?: AbortSignal;
}

export const JWT_EXPIRED_CODE = 8000013;
export const DEPLOY_RETRY_CODE = 8000000;

interface Envelope {
  success?: boolean;
  result?: unknown;
  errors?: { code?: number }[];
}

export async function apiRequest<T>(config: ApiConfig, label: string, path: string, init: RequestInit): Promise<T> {
  const response = await config.fetch(config.baseUrl + path, { ...init, signal: config.signal });
  const text = await response.text();
  let data: Envelope | null = null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === "object") data = parsed as Envelope;
  } catch {}
  if (!response.ok || data?.success === false) {
    throw new CloudflareApiError(label, response.status, text, data?.errors?.[0]?.code);
  }
  return data?.result as T;
}

export function isRetryable(error: unknown): boolean {
  if (error instanceof CloudflareApiError) {
    return error.status === 408 || error.status === 429 || error.status >= 500;
  }
  return error instanceof TypeError;
}

export interface RetryHooks {
  recover?: (error: unknown) => Promise<boolean>;
  retryable?: (error: unknown) => boolean;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function retry<T>(
  config: Pick<ApiConfig, "retries" | "retryDelayMs" | "signal">,
  task: () => Promise<T>,
  hooks: RetryHooks = {}
): Promise<T> {
  const retryable = hooks.retryable ?? isRetryable;
  for (let attempt = 0; ; attempt++) {
    config.signal?.throwIfAborted();
    try {
      return await task();
    } catch (error) {
      if (attempt >= config.retries) throw error;
      const recovered = hooks.recover ? await hooks.recover(error) : false;
      if (!recovered && !retryable(error)) throw error;
      if (!recovered) await sleep(Math.min(config.retryDelayMs * 2 ** attempt, 16000));
    }
  }
}
