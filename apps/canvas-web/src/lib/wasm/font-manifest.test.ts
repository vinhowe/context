import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BUNDLED_FONT_FILES, fontKeyFromFilename, preloadBundledFonts, registerBundledFonts } from "./font-manifest.ts";

const REPO_FONTS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../../assets/fonts");

function makeOkFetch(calls: string[]): typeof fetch {
  return (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push(url);
    return Promise.resolve(new Response(new Uint8Array([0, 1, 0, 0]), { status: 200 }));
  };
}

void describe("font-manifest", () => {
  void it("matches all 34 .ttf files on disk and excludes KaTeX-LICENSE.txt", () => {
    const diskTtfs = readdirSync(REPO_FONTS_DIR)
      .filter((name) => name.endsWith(".ttf"))
      .sort();
    assert.equal(BUNDLED_FONT_FILES.length, 34);
    assert.deepEqual([...BUNDLED_FONT_FILES], diskTtfs);
    assert.equal(BUNDLED_FONT_FILES.includes("KaTeX-LICENSE.txt" as never), false);
  });

  void it("strips .ttf case-insensitively to produce Rust FontRegistry stem keys", () => {
    assert.equal(fontKeyFromFilename("dm-sans-latin-wght-normal.ttf"), "dm-sans-latin-wght-normal");
    assert.equal(fontKeyFromFilename("KaTeX_Main-Regular.TTF"), "KaTeX_Main-Regular");
    assert.equal(fontKeyFromFilename("AlloVariableFriendly.ttf"), "AlloVariableFriendly");
  });

  void it("caches complete module-level preloads and retries after partial or failed fetches", async () => {
    const prevFetch = globalThis.fetch;
    try {
      let failOnce = true;
      const calls: string[] = [];
      globalThis.fetch = (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        calls.push(url);
        if (failOnce && url.endsWith("KaTeX_AMS-Regular.ttf")) {
          return Promise.resolve(new Response(null, { status: 404 }));
        }
        return Promise.resolve(new Response(new Uint8Array([0, 1, 0, 0]), { status: 200 }));
      };

      const partial = await preloadBundledFonts();
      assert.equal(partial.length, 33);
      assert.equal(calls.length, 34);

      failOnce = false;
      const firstFull = await preloadBundledFonts();
      assert.equal(firstFull.length, 34);
      assert.equal(calls.length, 68);

      const secondCached = await preloadBundledFonts();
      assert.equal(secondCached.length, 34);
      assert.equal(calls.length, 68);
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  void it("handles empty or throwing fetches without throwing", async () => {
    const customFetch = ((input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("Allo-Oblique.ttf")) {
        return Promise.reject(new Error("network offline"));
      }
      return Promise.resolve(new Response(new Uint8Array(0), { status: 200 }));
    }) as typeof fetch;

    const loaded = await preloadBundledFonts({ fetchImpl: customFetch, useCache: false });
    assert.equal(loaded.length, 0);
  });

  void it("registers all 34 font stems synchronously and fires onFontsUpdated once when changed", async () => {
    const calls: string[] = [];
    const registered: string[] = [];
    let updated = 0;

    const count = await registerBundledFonts(
      {
        registerFont: (key, bytes) => {
          registered.push(key);
          assert.equal(bytes.byteLength, 4);
          return key === "KaTeX_Main-Regular";
        },
        needsRedraw: () => false,
      },
      {
        fetchImpl: makeOkFetch(calls),
        useCache: false,
        onFontsUpdated: () => updated++,
      },
    );

    assert.equal(calls.length, 34);
    assert.equal(registered.length, 34);
    assert.equal(registered[0], "Allo-Oblique");
    assert.equal(count, 1);
    assert.equal(updated, 1);
  });

  void it("fires onFontsUpdated when needsRedraw is true and aborts cleanly if disposed mid-flight", async () => {
    const calls: string[] = [];
    let updated = 0;
    await registerBundledFonts(
      { registerFont: () => false, needsRedraw: () => true },
      { fetchImpl: makeOkFetch(calls), useCache: false, onFontsUpdated: () => updated++ },
    );
    assert.equal(updated, 1);

    let disposed = false;
    let touched = 0;
    const delayedFetch = ((input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(url);
      disposed = true;
      return Promise.resolve(new Response(new Uint8Array([0, 1, 0, 0]), { status: 200 }));
    }) as typeof fetch;

    const abortedCount = await registerBundledFonts(
      {
        registerFont: () => {
          touched++;
          return true;
        },
        needsRedraw: () => false,
      },
      {
        fetchImpl: delayedFetch,
        useCache: false,
        isDisposed: () => disposed,
        onFontsUpdated: () => updated++,
      },
    );
    assert.equal(abortedCount, 0);
    assert.equal(touched, 0);
    assert.equal(updated, 1);
  });
});
