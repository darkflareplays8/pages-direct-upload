import { createBLAKE3 } from "hash-wasm";
import { describe, expect, it } from "vitest";
import { getExtension, hashAsset, hashBase64, hashManifest, toBase64 } from "../src/assets";

function pattern(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i++) bytes[i] = (i * 31 + 7) % 256;
  return bytes;
}

describe("hashBase64", () => {
  it("matches the hash-wasm BLAKE3 reference used by wrangler", async () => {
    const reference = await createBLAKE3();
    const cases: [string, string][] = [
      ["", ""],
      ["", "txt"],
      ["aGVsbG8=", "html"],
      ["aGVsbG8=", ""],
      [toBase64(pattern(1023)), "js"],
      [toBase64(pattern(1024)), "js"],
      [toBase64(pattern(1025)), "css"],
      [toBase64(pattern(100000)), "png"],
    ];
    for (const [base64, extension] of cases) {
      const expected = reference.init().update(base64).update(extension).digest("hex").slice(0, 32);
      expect(hashBase64(base64, extension)).toBe(expected);
    }
  });

  it("returns 32 lowercase hex characters", () => {
    expect(hashAsset("hello", "txt")).toMatch(/^[0-9a-f]{32}$/);
  });

  it("hashes strings and equivalent bytes identically", () => {
    expect(hashAsset("héllo", "txt")).toBe(hashAsset(new TextEncoder().encode("héllo"), "txt"));
  });

  it("depends on the extension", () => {
    expect(hashAsset("same", "txt")).not.toBe(hashAsset("same", "html"));
  });
});

describe("toBase64", () => {
  it("matches Buffer for sizes around the chunk boundary", () => {
    for (const size of [0, 1, 2, 3, 0x7fff, 0x8000, 0x8001, 70000]) {
      const bytes = pattern(size);
      expect(toBase64(bytes)).toBe(Buffer.from(bytes).toString("base64"));
    }
  });
});

describe("getExtension", () => {
  it("follows Node extname semantics", () => {
    expect(getExtension("/a/b.txt")).toBe("txt");
    expect(getExtension("/a/b.tar.gz")).toBe("gz");
    expect(getExtension("/a/noext")).toBe("");
    expect(getExtension("/a/.gitignore")).toBe("");
    expect(getExtension("/a/.config.json")).toBe("json");
    expect(getExtension("/a/trailing.")).toBe("");
    expect(getExtension("/dir.d/file")).toBe("");
  });
});

describe("hashManifest", () => {
  it("returns 32 lowercase hex characters", () => {
    expect(hashManifest({ "/a.txt": "h1" })).toMatch(/^[0-9a-f]{32}$/);
  });

  it("is independent of key insertion order", () => {
    const a: Record<string, string> = { "/a.txt": "h1", "/b.txt": "h2" };
    const b: Record<string, string> = { "/b.txt": "h2", "/a.txt": "h1" };
    expect(hashManifest(a)).toBe(hashManifest(b));
  });

  it("changes when any path or hash changes", () => {
    const base = hashManifest({ "/a.txt": "h1", "/b.txt": "h2" });
    expect(hashManifest({ "/a.txt": "h1", "/b.txt": "h3" })).not.toBe(base);
    expect(hashManifest({ "/a.txt": "h1", "/c.txt": "h2" })).not.toBe(base);
    expect(hashManifest({ "/a.txt": "h1" })).not.toBe(base);
  });
});
