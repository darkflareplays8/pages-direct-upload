import { build } from "esbuild";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";

describe("bundle", () => {
  it("bundles for a neutral platform without Node built-ins and stays under 50 KB", async () => {
    const result = await build({
      entryPoints: ["src/index.ts"],
      bundle: true,
      minify: true,
      format: "esm",
      platform: "neutral",
      target: "es2022",
      write: false,
    });
    const code = result.outputFiles[0]!.text;
    const raw = Buffer.byteLength(code);
    const gzipped = gzipSync(code).length;
    console.log(`bundle size: ${raw} bytes minified, ${gzipped} bytes gzipped`);
    expect(raw).toBeLessThan(50 * 1024);
    expect(code).not.toMatch(/["']node:/);
    expect(code).not.toMatch(/\brequire\(/);
  });
});
