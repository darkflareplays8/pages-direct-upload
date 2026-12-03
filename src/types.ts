export type FileContent = string | Uint8Array;

export type Files = Record<string, FileContent> | Map<string, FileContent>;

export interface DeployOptions {
  accountId: string;
  projectName: string;
  apiToken: string;
  branch?: string;
  commitMessage?: string;
  commitHash?: string;
  commitDirty?: boolean;
  contentTypes?: Record<string, string>;
  maxBatchChars?: number;
  concurrency?: number;
  retries?: number;
  retryDelayMs?: number;
  skipCaching?: boolean;
  skipIfInFlight?: boolean;
  signal?: AbortSignal;
  fetch?: typeof fetch;
  baseUrl?: string;
  onProgress?: (done: number, total: number) => void;
}

export interface DeployResult {
  id: string;
  url: string;
  environment: string;
  aliases: string[];
  fileCount: number;
  uploaded: number;
  skipped: number;
  hashesUpserted: boolean;
  raw: unknown;
}

export interface Asset {
  base64: string;
  contentType: string;
}

export interface PreparedFiles {
  manifest: Record<string, string>;
  assets: Map<string, Asset>;
  headers: string | undefined;
  redirects: string | undefined;
}
