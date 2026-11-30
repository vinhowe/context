import { canvasFontUrl } from "../host-config.ts";

/** Sorted manifest of all 34 bundled `.ttf` fonts (14 voice + 20 KaTeX math) under `/assets/fonts/`. */
export const BUNDLED_FONT_FILES = [
  "Allo-Oblique.ttf",
  "AlloVariableFriendly.ttf",
  "KaTeX_AMS-Regular.ttf",
  "KaTeX_Caligraphic-Bold.ttf",
  "KaTeX_Caligraphic-Regular.ttf",
  "KaTeX_Fraktur-Bold.ttf",
  "KaTeX_Fraktur-Regular.ttf",
  "KaTeX_Main-Bold.ttf",
  "KaTeX_Main-BoldItalic.ttf",
  "KaTeX_Main-Italic.ttf",
  "KaTeX_Main-Regular.ttf",
  "KaTeX_Math-BoldItalic.ttf",
  "KaTeX_Math-Italic.ttf",
  "KaTeX_SansSerif-Bold.ttf",
  "KaTeX_SansSerif-Italic.ttf",
  "KaTeX_SansSerif-Regular.ttf",
  "KaTeX_Script-Regular.ttf",
  "KaTeX_Size1-Regular.ttf",
  "KaTeX_Size2-Regular.ttf",
  "KaTeX_Size3-Regular.ttf",
  "KaTeX_Size4-Regular.ttf",
  "KaTeX_Typewriter-Regular.ttf",
  "comic-relief-latin-400-normal.ttf",
  "comic-relief-latin-700-normal.ttf",
  "dm-sans-latin-wght-italic.ttf",
  "dm-sans-latin-wght-normal.ttf",
  "ibm-plex-mono-latin-400-italic.ttf",
  "ibm-plex-mono-latin-400-normal.ttf",
  "ibm-plex-mono-latin-600-italic.ttf",
  "ibm-plex-mono-latin-600-normal.ttf",
  "source-serif-pro-latin-400-italic.ttf",
  "source-serif-pro-latin-400-normal.ttf",
  "source-serif-pro-latin-600-italic.ttf",
  "source-serif-pro-latin-600-normal.ttf",
] as const;

interface BundledFontAsset {
  readonly key: string;
  readonly bytes: Uint8Array;
}

interface PreloadFontsOptions {
  fetchImpl?: typeof fetch | undefined;
  useCache?: boolean | undefined;
}

interface FontRegistryTarget {
  registerFont(key: string, bytes: Uint8Array): boolean;
  needsRedraw(): boolean;
}

interface RegisterFontsOptions extends PreloadFontsOptions {
  isDisposed?: (() => boolean) | undefined;
  onFontsUpdated?: (() => void) | undefined;
}

let cachedPreload: Promise<readonly BundledFontAsset[]> | null = null;

/** Strip `.ttf` (case-insensitively) to match `FontRegistry::load_from_dir` stem keys. */
export function fontKeyFromFilename(filename: string): string {
  return filename.replace(/\.ttf$/i, "");
}

async function fetchOneFont(file: string, fetchFn: typeof fetch): Promise<BundledFontAsset | null> {
  try {
    const res = await fetchFn(canvasFontUrl(file));
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    if (buf.byteLength === 0) return null;
    return { key: fontKeyFromFilename(file), bytes: new Uint8Array(buf) };
  } catch {
    return null;
  }
}

async function loadAllFonts(fetchFn: typeof fetch): Promise<readonly BundledFontAsset[]> {
  const results = await Promise.all(BUNDLED_FONT_FILES.map((file) => fetchOneFont(file, fetchFn)));
  return results.filter((entry): entry is BundledFontAsset => entry !== null);
}

/** Fetch all 34 bundled `.ttf` files, caching only complete preloads across board switches. */
export function preloadBundledFonts(opts?: PreloadFontsOptions): Promise<readonly BundledFontAsset[]> {
  const fetchFn = opts?.fetchImpl ?? (typeof globalThis.fetch === "function" ? globalThis.fetch : undefined);
  if (!fetchFn) return Promise.resolve([]);
  const useModuleCache = !opts?.fetchImpl && opts?.useCache !== false;
  if (!useModuleCache) return loadAllFonts(fetchFn);
  if (cachedPreload) return cachedPreload;
  const pending = loadAllFonts(fetchFn).then(
    (assets) => {
      if (assets.length < BUNDLED_FONT_FILES.length && cachedPreload === pending) {
        cachedPreload = null;
      }
      return assets;
    },
    (err: unknown) => {
      if (cachedPreload === pending) cachedPreload = null;
      throw err;
    },
  );
  cachedPreload = pending;
  return pending;
}

function applyFontBatch(
  target: FontRegistryTarget,
  assets: readonly BundledFontAsset[],
  isDisposed: () => boolean,
): { changed: number; aborted: boolean } {
  let changed = 0;
  for (const asset of assets) {
    if (isDisposed()) return { changed: 0, aborted: true };
    if (target.registerFont(asset.key, asset.bytes)) changed++;
  }
  return { changed, aborted: false };
}

function notifyIfUpdated(target: FontRegistryTarget, changed: number, onUpdated: (() => void) | undefined): void {
  if (onUpdated && (changed > 0 || target.needsRedraw())) {
    onUpdated();
  }
}

/** Preload all bundled fonts and register them synchronously as one batch into `target`. */
export async function registerBundledFonts(
  target: FontRegistryTarget,
  opts: RegisterFontsOptions = {},
): Promise<number> {
  const isDisposed = opts.isDisposed ?? (() => false);
  const assets = await preloadBundledFonts(opts);
  if (isDisposed() || assets.length === 0) return 0;
  const { changed, aborted } = applyFontBatch(target, assets, isDisposed);
  if (aborted || isDisposed()) return 0;
  notifyIfUpdated(target, changed, opts.onFontsUpdated);
  return changed;
}
