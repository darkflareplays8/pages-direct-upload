import { describe, expect, it } from "vitest";
import { buildManifest, normalizePath, truncateUtf8 } from "../src/assets";
import { makeBatches, runPool } from "../src/batch";
import { decodeJwt, isExpiring } from "../src/jwt";
import { createContentTypeResolver } from "../src/mime";
import { makeJwt } from "./helpers";

describe("normalizePath", () => {
  it("adds a leading slash and converts backslashes", () => {
    expect(normalizePath("index.html")).toBe("/index.html");
    expect(normalizePath("/a/b.txt")).toBe("/a/b.txt");
    expect(normalizePath("a\\b.txt")).toBe("/a/b.txt");
    expect(normalizePath("///a.txt")).toBe("/a.txt");
  });

  it("rejects empty, directory, and traversal paths", () => {
    for (const bad of ["", "/", "a/", "a/../b", "./a", "a//b"]) {
      expect(() => normalizePath(bad)).toThrow(/Invalid file path/);
    }
  });
});

describe("buildManifest", () => {
  it("accepts records and maps", () => {
    const fromRecord = buildManifest({ "a.txt": "one", "/b.txt": "two" });
    const fromMap = buildManifest(new Map([["a.txt", "one"], ["/b.txt", "two"]]));
    expect(Object.keys(fromRecord.manifest)).toEqual(["/a.txt", "/b.txt"]);
    expect(fromMap.manifest).toEqual(fromRecord.manifest);
  });

  it("deduplicates identical content into one asset", () => {
    const { manifest, assets } = buildManifest({ "a.txt": "same", "b.txt": "same", "c.txt": "other" });
    expect(Object.keys(manifest)).toHaveLength(3);
    expect(assets.size).toBe(2);
    expect(manifest["/a.txt"]).toBe(manifest["/b.txt"]);
  });

  it("separates _headers and _redirects from the manifest", () => {
    const prepared = buildManifest({ "index.html": "x", _headers: "/*\n  A: b\n", "/_redirects": new TextEncoder().encode("/a /b 302\n") });
    expect(Object.keys(prepared.manifest)).toEqual(["/index.html"]);
    expect(prepared.headers).toBe("/*\n  A: b\n");
    expect(prepared.redirects).toBe("/a /b 302\n");
  });

  it("rejects duplicate normalized paths", () => {
    expect(() => buildManifest({ "a.txt": "1", "/a.txt": "2" })).toThrow(/Duplicate/);
  });

  it("rejects worker and routes files", () => {
    expect(() => buildManifest({ "_worker.js": "x" })).toThrow(/not supported/);
    expect(() => buildManifest({ "_worker.js/index.js": "x" })).toThrow(/not supported/);
    expect(() => buildManifest({ "_routes.json": "{}" })).toThrow(/not supported/);
  });

  it("assigns content types with overrides and a fallback", () => {
    const { assets, manifest } = buildManifest(
      { "a.lua": "x", "b.html": "y", "c.weird": "z", "d": "w" },
      { lua: "text/plain" }
    );
    expect(assets.get(manifest["/a.lua"]!)?.contentType).toBe("text/plain");
    expect(assets.get(manifest["/b.html"]!)?.contentType).toBe("text/html");
    expect(assets.get(manifest["/c.weird"]!)?.contentType).toBe("application/octet-stream");
    expect(assets.get(manifest["/d"]!)?.contentType).toBe("application/octet-stream");
  });
});

describe("createContentTypeResolver", () => {
  it("is case-insensitive and tolerates leading dots in overrides", () => {
    const resolve = createContentTypeResolver({ ".Foo": "x/foo" });
    expect(resolve("FOO")).toBe("x/foo");
    expect(resolve("PNG")).toBe("image/png");
    expect(resolve("constructor")).toBe("application/octet-stream");
  });
});

describe("truncateUtf8", () => {
  it("never splits a character", () => {
    expect(truncateUtf8("abc", 10)).toBe("abc");
    expect(truncateUtf8("ééé", 5)).toBe("éé");
    expect(truncateUtf8("a😀b", 4)).toBe("a");
  });
});

describe("makeBatches", () => {
  const assets = new Map([
    ["a", { base64: "x".repeat(10), contentType: "t" }],
    ["b", { base64: "x".repeat(10), contentType: "t" }],
    ["c", { base64: "x".repeat(10), contentType: "t" }],
    ["big", { base64: "x".repeat(100), contentType: "t" }],
  ]);

  it("splits by character budget", () => {
    expect(makeBatches(["a", "b", "c"], assets, 20)).toEqual([["a", "b"], ["c"]]);
  });

  it("puts an oversized asset alone in its own batch", () => {
    expect(makeBatches(["a", "big", "b"], assets, 20)).toEqual([["a"], ["big"], ["b"]]);
  });

  it("splits by file count", () => {
    expect(makeBatches(["a", "b", "c"], assets, 1000, 2)).toEqual([["a", "b"], ["c"]]);
  });

  it("returns no batches for no hashes", () => {
    expect(makeBatches([], assets, 20)).toEqual([]);
  });
});

describe("runPool", () => {
  it("respects the concurrency limit", async () => {
    let active = 0;
    let peak = 0;
    const tasks = Array.from({ length: 8 }, () => async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
    });
    await runPool(tasks, 3);
    expect(peak).toBe(3);
  });

  it("stops starting new tasks after a failure", async () => {
    let started = 0;
    const tasks = Array.from({ length: 6 }, (_, i) => async () => {
      started += 1;
      if (i === 0) throw new Error("boom");
    });
    await expect(runPool(tasks, 1)).rejects.toThrow("boom");
    expect(started).toBe(1);
  });

  it("handles an empty task list", async () => {
    await expect(runPool([], 3)).resolves.toBeUndefined();
  });
});

describe("jwt", () => {
  it("decodes base64url payloads", () => {
    const token = makeJwt({ exp: 100, iat: 10, max_file_count_allowed: 20000, note: "ü?>" });
    expect(decodeJwt(token)).toMatchObject({ exp: 100, iat: 10, max_file_count_allowed: 20000 });
  });

  it("rejects malformed tokens", () => {
    expect(() => decodeJwt("nope")).toThrow(/Invalid upload token/);
  });

  it("flags tokens that are about to expire", () => {
    const now = 1_000_000_000_000;
    const soon = makeJwt({ exp: Math.floor(now / 1000) + 30 });
    const later = makeJwt({ exp: Math.floor(now / 1000) + 1800 });
    expect(isExpiring(soon, 60, now)).toBe(true);
    expect(isExpiring(later, 60, now)).toBe(false);
  });
});
