const BUILTIN: [string, string][] = [
  ["html", "text/html"],
  ["htm", "text/html"],
  ["css", "text/css"],
  ["js", "text/javascript"],
  ["mjs", "text/javascript"],
  ["cjs", "text/javascript"],
  ["json", "application/json"],
  ["map", "application/json"],
  ["webmanifest", "application/manifest+json"],
  ["txt", "text/plain"],
  ["md", "text/markdown"],
  ["csv", "text/csv"],
  ["xml", "application/xml"],
  ["yaml", "text/yaml"],
  ["yml", "text/yaml"],
  ["toml", "application/toml"],
  ["lua", "text/x-lua"],
  ["svg", "image/svg+xml"],
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
  ["avif", "image/avif"],
  ["ico", "image/vnd.microsoft.icon"],
  ["bmp", "image/bmp"],
  ["woff", "font/woff"],
  ["woff2", "font/woff2"],
  ["ttf", "font/ttf"],
  ["otf", "font/otf"],
  ["mp3", "audio/mpeg"],
  ["wav", "audio/wav"],
  ["ogg", "audio/ogg"],
  ["mp4", "video/mp4"],
  ["webm", "video/webm"],
  ["pdf", "application/pdf"],
  ["zip", "application/zip"],
  ["gz", "application/gzip"],
  ["wasm", "application/wasm"],
];

export const DEFAULT_CONTENT_TYPE = "application/octet-stream";

export function createContentTypeResolver(overrides?: Record<string, string>): (extension: string) => string {
  const table = new Map(BUILTIN);
  if (overrides) {
    for (const [key, value] of Object.entries(overrides)) {
      table.set(key.replace(/^\./, "").toLowerCase(), value);
    }
  }
  return (extension) => table.get(extension.toLowerCase()) ?? DEFAULT_CONTENT_TYPE;
}
