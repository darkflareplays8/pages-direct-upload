import type { Asset } from "./types";

export const MAX_BATCH_FILES = 1000;

export function makeBatches(
  hashes: string[],
  assets: Map<string, Asset>,
  maxChars: number,
  maxFiles = MAX_BATCH_FILES
): string[][] {
  const batches: string[][] = [];
  let current: string[] = [];
  let chars = 0;
  for (const hash of hashes) {
    const size = assets.get(hash)?.base64.length ?? 0;
    if (current.length > 0 && (chars + size > maxChars || current.length >= maxFiles)) {
      batches.push(current);
      current = [];
      chars = 0;
    }
    current.push(hash);
    chars += size;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

export async function runPool(tasks: (() => Promise<void>)[], concurrency: number): Promise<void> {
  let next = 0;
  let failed = false;
  const worker = async (): Promise<void> => {
    while (!failed && next < tasks.length) {
      const task = tasks[next++]!;
      try {
        await task();
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  const count = Math.max(1, Math.min(concurrency, tasks.length));
  await Promise.all(Array.from({ length: count }, () => worker()));
}
