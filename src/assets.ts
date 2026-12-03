import { blake3 } from "@noble/hashes/blake3.js";
import { createContentTypeResolver } from "./mime";
import type { Asset, FileContent, Files, PreparedFiles } from "./types";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const MAX_ASSET_BYTES = 26214400;

export function toBytes(content: FileContent): Uint8Array {
  return typeof content === "string" ? encoder.encode(content) : content;
}

export function toBase64(bytes: Uint8Array): string {
  const native = (bytes as Uint8Array & { toBase64?: () => string }).toBase64;
  if (typeof native === "function") return native.call(bytes);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function toHex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

export function hashBase64(base64: string, extension: string): string {
  return toHex(blake3(encoder.encode(base64 + extension))).slice(0, 32);
}

export function hashAsset(content: FileContent, extension: string): string {
  return hashBase64(toBase64(toBytes(content)), extension);
}

export function getExtension(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1) : "";
}

export function normalizePath(path: string): string {
  const normalized = "/" + path.replace(/\\/g, "/").replace(/^\/+/, "");
  const segments = normalized.split("/").slice(1);
  if (normalized.endsWith("/") || segments.some((s) => s === "" || s === "." || s === "..")) {
    throw new Error(`Invalid file path: "${path}"`);
  }
  return normalized;
}

export function truncateUtf8(value: string, maxBytes: number): string {
  if (encoder.encode(value).length <= maxBytes) return value;
  let result = "";
  let bytes = 0;
  for (const char of value) {
    const size = encoder.encode(char).length;
    if (bytes + size > maxBytes) break;
    result += char;
    bytes += size;
  }
  return result;
}

function toText(content: FileContent): string {
  return typeof content === "string" ? content : decoder.decode(content);
}

export function hashManifest(manifest: Record<string, string>): string {
  const entries = Object.keys(manifest)
    .sort()
    .map((path) => `${path}:${manifest[path]}`)
    .join("\n");
  return toHex(blake3(encoder.encode(entries))).slice(0, 32);
}

export function buildManifest(files: Files, contentTypes?: Record<string, string>): PreparedFiles {
  const resolveContentType = createContentTypeResolver(contentTypes);
  const entries = files instanceof Map ? files.entries() : Object.entries(files);
  const manifest: Record<string, string> = {};
  const assets = new Map<string, Asset>();
  const seen = new Set<string>();
  let headers: string | undefined;
  let redirects: string | undefined;

  for (const [rawPath, content] of entries) {
    const path = normalizePath(rawPath);
    if (seen.has(path)) throw new Error(`Duplicate file path: ${path}`);
    seen.add(path);

    if (path === "/_headers") {
      headers = toText(content);
      continue;
    }
    if (path === "/_redirects") {
      redirects = toText(content);
      continue;
    }
    if (path === "/_routes.json" || path === "/_worker.js" || path.startsWith("/_worker.js/")) {
      throw new Error(`${path} is not supported: only static files can be deployed`);
    }

    const bytes = toBytes(content);
    if (bytes.length > MAX_ASSET_BYTES) {
      throw new Error(`${path} is ${bytes.length} bytes, which exceeds the ${MAX_ASSET_BYTES} byte file limit`);
    }
    const base64 = toBase64(bytes);
    const extension = getExtension(path);
    const hash = hashBase64(base64, extension);
    manifest[path] = hash;
    if (!assets.has(hash)) assets.set(hash, { base64, contentType: resolveContentType(extension) });
  }

  return { manifest, assets, headers, redirects };
}
