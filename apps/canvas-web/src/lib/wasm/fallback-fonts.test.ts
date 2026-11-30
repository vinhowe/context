import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("#lib/") && !specifier.endsWith(".ts")) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

const {
  ensureFallbackFonts,
  FALLBACK_SCRIPT_ARABIC,
  FALLBACK_SCRIPT_CJK,
  FALLBACK_SCRIPT_DEVANAGARI,
  FALLBACK_SCRIPT_EMOJI,
  FALLBACK_SCRIPT_HEBREW,
  FALLBACK_SCRIPT_OTHER_NON_LATIN,
  FALLBACK_SCRIPT_THAI,
  selectFallbackFontFiles,
} = await import("./fallback-fonts.ts");

const FALLBACK_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../../assets/fallback-fonts");

void describe("fallback-fonts", () => {
  void it("maps script bitmask flags to staged fallback .ttf files on disk", () => {
    assert.deepEqual(selectFallbackFontFiles(0), []);
    assert.deepEqual(selectFallbackFontFiles(FALLBACK_SCRIPT_CJK), ["DroidSansFallbackFull.ttf"]);
    assert.deepEqual(selectFallbackFontFiles(FALLBACK_SCRIPT_CJK | FALLBACK_SCRIPT_OTHER_NON_LATIN), [
      "DroidSansFallbackFull.ttf",
    ]);
    assert.deepEqual(selectFallbackFontFiles(FALLBACK_SCRIPT_ARABIC | FALLBACK_SCRIPT_EMOJI), [
      "NotoSansArabic-Regular.ttf",
      "NotoEmoji-VariableFont_wght.ttf",
    ]);
    const allFiles = selectFallbackFontFiles(
      FALLBACK_SCRIPT_CJK |
        FALLBACK_SCRIPT_ARABIC |
        FALLBACK_SCRIPT_EMOJI |
        FALLBACK_SCRIPT_OTHER_NON_LATIN |
        FALLBACK_SCRIPT_HEBREW |
        FALLBACK_SCRIPT_THAI |
        FALLBACK_SCRIPT_DEVANAGARI,
    );
    assert.equal(allFiles.length, 6);
    for (const file of allFiles) {
      assert.equal(existsSync(resolve(FALLBACK_DIR, file)), true, `Missing staged fallback font: ${file}`);
    }
  });

  void it("fetches only needed fallback fonts, deduplicates concurrent calls, and notifies onFontsUpdated", async () => {
    const calls: string[] = [];
    const registered: string[] = [];
    let needed = FALLBACK_SCRIPT_ARABIC | FALLBACK_SCRIPT_EMOJI;
    let updated = 0;

    let releaseFetch: (() => void) | undefined;
    const gate = new Promise<void>((res) => {
      releaseFetch = res;
    });

    const slowFetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(url);
      await gate;
      return new Response(new Uint8Array([0, 1, 0, 0]), { status: 200 });
    }) as typeof fetch;

    const target = {
      neededFallbackScripts: () => needed,
      registerFont: (key: string) => {
        registered.push(key);
        if (key === "NotoSansArabic-Regular") needed &= ~FALLBACK_SCRIPT_ARABIC;
        if (key === "NotoEmoji-VariableFont_wght") needed &= ~FALLBACK_SCRIPT_EMOJI;
        return true;
      },
      needsRedraw: () => false,
    };

    const p1 = ensureFallbackFonts(target, {
      fetchImpl: slowFetch,
      useCache: false,
      onFontsUpdated: () => updated++,
    });
    const p2 = ensureFallbackFonts(target, {
      fetchImpl: slowFetch,
      useCache: false,
      onFontsUpdated: () => updated++,
    });
    releaseFetch?.();

    const [c1, c2] = await Promise.all([p1, p2]);
    assert.equal(calls.length, 2);
    assert.equal(
      calls.every((u) => u.startsWith("/assets/fallback-fonts/")),
      true,
    );
    assert.deepEqual(registered, ["NotoSansArabic-Regular", "NotoEmoji-VariableFont_wght"]);
    assert.equal(c1, 2);
    assert.equal(c2, 0);
    assert.equal(needed, 0);
    assert.equal(updated, 1);
  });

  void it("caches downloaded bytes at module level across targets and handles failures/disposal gracefully", async () => {
    const prevFetch = globalThis.fetch;
    try {
      const calls: string[] = [];
      globalThis.fetch = (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        calls.push(url);
        return Promise.resolve(new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 }));
      };

      const reg1: string[] = [];
      const t1 = {
        neededFallbackScripts: () => FALLBACK_SCRIPT_ARABIC,
        registerFont: (key: string) => {
          reg1.push(key);
          return true;
        },
        needsRedraw: () => false,
      };
      const reg2: string[] = [];
      const t2 = {
        neededFallbackScripts: () => FALLBACK_SCRIPT_ARABIC,
        registerFont: (key: string) => {
          reg2.push(key);
          return true;
        },
        needsRedraw: () => false,
      };

      assert.equal(await ensureFallbackFonts(t1), 1);
      assert.equal(await ensureFallbackFonts(t2), 1);
      assert.equal(calls.length, 1);
      assert.deepEqual(reg1, ["NotoSansArabic-Regular"]);
      assert.deepEqual(reg2, ["NotoSansArabic-Regular"]);

      const failFetch = (() => Promise.reject(new Error("offline"))) as unknown as typeof fetch;
      let failUpdated = 0;
      const t3 = {
        neededFallbackScripts: () => FALLBACK_SCRIPT_CJK,
        registerFont: () => true,
        needsRedraw: () => false,
      };
      assert.equal(
        await ensureFallbackFonts(t3, {
          fetchImpl: failFetch,
          useCache: false,
          onFontsUpdated: () => failUpdated++,
        }),
        0,
      );
      assert.equal(failUpdated, 0);

      let disposed = false;
      const delayedFetch = (() => {
        disposed = true;
        return Promise.resolve(new Response(new Uint8Array([5, 6, 7, 8]), { status: 200 }));
      }) as unknown as typeof fetch;
      let disposedTouches = 0;
      const t4 = {
        neededFallbackScripts: () => FALLBACK_SCRIPT_EMOJI,
        registerFont: () => {
          disposedTouches += 1;
          return true;
        },
        needsRedraw: () => false,
      };
      assert.equal(
        await ensureFallbackFonts(t4, {
          fetchImpl: delayedFetch,
          useCache: false,
          isDisposed: () => disposed,
        }),
        0,
      );
      assert.equal(disposedTouches, 0);
    } finally {
      globalThis.fetch = prevFetch;
    }
  });
});
