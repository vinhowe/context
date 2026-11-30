import { canvasFallbackFontUrl } from "#lib/host-config";
import { fontKeyFromFilename } from "#lib/wasm/font-manifest";

export const FALLBACK_SCRIPT_CJK = 1 << 0;
export const FALLBACK_SCRIPT_ARABIC = 1 << 1;
export const FALLBACK_SCRIPT_EMOJI = 1 << 2;
export const FALLBACK_SCRIPT_OTHER_NON_LATIN = 1 << 3;
export const FALLBACK_SCRIPT_HEBREW = 1 << 4;
export const FALLBACK_SCRIPT_THAI = 1 << 5;
export const FALLBACK_SCRIPT_DEVANAGARI = 1 << 6;

const SCRIPT_FONT_ENTRIES: readonly (readonly [number, string])[] = [
  [FALLBACK_SCRIPT_CJK | FALLBACK_SCRIPT_OTHER_NON_LATIN, "DroidSansFallbackFull.ttf"],
  [FALLBACK_SCRIPT_ARABIC, "NotoSansArabic-Regular.ttf"],
  [FALLBACK_SCRIPT_EMOJI, "NotoEmoji-VariableFont_wght.ttf"],
  [FALLBACK_SCRIPT_HEBREW, "NotoSansHebrew-Regular.ttf"],
  [FALLBACK_SCRIPT_THAI, "NotoSansThai-Regular.ttf"],
  [FALLBACK_SCRIPT_DEVANAGARI, "NotoSansDevanagari-Regular.ttf"],
];

interface FallbackFontAsset {
  readonly key: string;
  readonly bytes: Uint8Array;
}

export interface FallbackFontTarget {
  registerFont(key: string, bytes: Uint8Array): boolean;
  neededFallbackScripts(): number;
  needsRedraw(): boolean;
}

export interface EnsureFallbackFontsOptions {
  fetchImpl?: typeof fetch | undefined;
  useCache?: boolean | undefined;
  isDisposed?: (() => boolean) | undefined;
  onFontsUpdated?: (() => void) | undefined;
}

const cachedFontBytes = new Map<string, Uint8Array>();
const inflightFontFetches = new Map<string, Promise<Uint8Array | null>>();
const targetActiveFetches = new WeakMap<FallbackFontTarget, Set<string>>();
const targetAttemptedFiles = new WeakMap<FallbackFontTarget, Set<string>>();

/** Map a Rust `neededFallbackScripts()` bitmask to the unique fallback `.ttf` filenames required. */
export function selectFallbackFontFiles(scriptMask: number): string[] {
  if ((scriptMask | 0) === 0) return [];
  const files: string[] = [];
  for (const [bits, file] of SCRIPT_FONT_ENTRIES) {
    if ((scriptMask & bits) !== 0 && !files.includes(file)) {
      files.push(file);
    }
  }
  return files;
}

function getOrCreateTargetSet(map: WeakMap<FallbackFontTarget, Set<string>>, target: FallbackFontTarget): Set<string> {
  let set = map.get(target);
  if (!set) {
    set = new Set();
    map.set(target, set);
  }
  return set;
}

async function fetchFallbackBytes(file: string, fetchFn: typeof fetch): Promise<Uint8Array | null> {
  try {
    const res = await fetchFn(canvasFallbackFontUrl(file));
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    if (buf.byteLength === 0) return null;
    return new Uint8Array(buf);
  } catch {
    return null;
  }
}

async function loadFallbackFont(
  file: string,
  fetchFn: typeof fetch,
  useCache: boolean,
): Promise<FallbackFontAsset | null> {
  if (useCache) {
    const cached = cachedFontBytes.get(file);
    if (cached) return { key: fontKeyFromFilename(file), bytes: cached };
    const existing = inflightFontFetches.get(file);
    if (existing) {
      const bytes = await existing;
      return bytes ? { key: fontKeyFromFilename(file), bytes } : null;
    }
  }
  const pending = fetchFallbackBytes(file, fetchFn).then((bytes) => {
    if (useCache && bytes) cachedFontBytes.set(file, bytes);
    return bytes;
  });
  if (useCache) {
    inflightFontFetches.set(file, pending);
    void pending.finally(() => {
      if (inflightFontFetches.get(file) === pending) inflightFontFetches.delete(file);
    });
  }
  const bytes = await pending;
  return bytes ? { key: fontKeyFromFilename(file), bytes } : null;
}

function claimFilesToFetch(target: FallbackFontTarget, neededFiles: readonly string[], useCache: boolean): string[] {
  const active = getOrCreateTargetSet(targetActiveFetches, target);
  const attempted = getOrCreateTargetSet(targetAttemptedFiles, target);
  const files: string[] = [];
  for (const file of neededFiles) {
    if (active.has(file)) continue;
    if (useCache && attempted.has(file)) continue;
    active.add(file);
    if (useCache) attempted.add(file);
    files.push(file);
  }
  return files;
}

function registerLoadedAssets(
  target: FallbackFontTarget,
  assets: readonly (FallbackFontAsset | null)[],
  isDisposed: () => boolean,
): number {
  let changed = 0;
  for (const asset of assets) {
    if (!asset || isDisposed()) continue;
    if (target.registerFont(asset.key, asset.bytes)) changed += 1;
  }
  return changed;
}

function resolveFetchFn(fetchImpl?: typeof fetch): typeof fetch | undefined {
  if (fetchImpl) return fetchImpl;
  return typeof globalThis.fetch === "function" ? globalThis.fetch : undefined;
}

function releaseClaimedFiles(target: FallbackFontTarget, files: readonly string[]): void {
  const active = getOrCreateTargetSet(targetActiveFetches, target);
  for (const file of files) active.delete(file);
}

async function fetchClaimedFonts(
  target: FallbackFontTarget,
  files: readonly string[],
  fetchFn: typeof fetch,
  useCache: boolean,
): Promise<readonly (FallbackFontAsset | null)[]> {
  try {
    return await Promise.all(files.map((file) => loadFallbackFont(file, fetchFn, useCache)));
  } finally {
    releaseClaimedFiles(target, files);
  }
}

function notifyFallbackUpdated(target: FallbackFontTarget, changed: number, onUpdated: (() => void) | undefined): void {
  if (onUpdated && (changed > 0 || target.needsRedraw())) {
    onUpdated();
  }
}

/** Lazily fetch and register any missing `/assets/fallback-fonts/*.ttf` needed by `target`. */
export async function ensureFallbackFonts(
  target: FallbackFontTarget,
  opts: EnsureFallbackFontsOptions = {},
): Promise<number> {
  const fetchFn = resolveFetchFn(opts.fetchImpl);
  const neededFiles = selectFallbackFontFiles(target.neededFallbackScripts());
  if (!fetchFn || neededFiles.length === 0) return 0;
  const useCache = !opts.fetchImpl && opts.useCache !== false;
  const filesToFetch = claimFilesToFetch(target, neededFiles, useCache);
  if (filesToFetch.length === 0) return 0;

  const results = await fetchClaimedFonts(target, filesToFetch, fetchFn, useCache);
  const isDisposed = opts.isDisposed ?? (() => false);
  if (isDisposed()) return 0;
  const changed = registerLoadedAssets(target, results, isDisposed);
  if (isDisposed()) return 0;
  notifyFallbackUpdated(target, changed, opts.onFontsUpdated);
  return changed;
}
