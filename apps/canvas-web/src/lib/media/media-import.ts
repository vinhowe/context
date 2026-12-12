import { canvasApiUrl } from "../host-config.ts";
import { extractBareHttpUrl, pasteBareUrlToCanvas } from "../link-unfurl.ts";
import { isTypingTarget } from "../pointer-modifiers.ts";
import type { CanvasBridge } from "../wasm/bridge.ts";
import { canvasCall, staticCall } from "../wasm/client-delegates.ts";
import { type BlobCache, computeSha256Hex, MAX_BLOB_BYTES, type MediaMime, validateMediaMagic } from "./blob-cache.ts";
import { decodeHtmlImageSource } from "./hdr-image.ts";
import type { PdfRasterizer } from "./pdf-rasterizer.ts";

export type MediaNoticeId = "media.import_unsupported" | "media.import_too_large" | "media.import_failed";

export interface PdfRangePromptState {
  fileName: string;
  pageCount: number;
}

export interface MediaImportUiState {
  noticeCopyId: MediaNoticeId | null;
  pdfPrompt: PdfRangePromptState | null;
}

export interface MediaCreateItem {
  source: { kind: "image"; blob: string; mime: MediaMime } | { kind: "pdf_page"; blob: string; page_index: number };
  width: number;
  height: number;
  is_locked: false;
}

export interface MediaImportContext {
  getBridge: () => CanvasBridge | null;
  getViewportSize?: (() => { width: number; height: number }) | undefined;
  isReadOnly: () => boolean;
  isGuest: () => boolean;
  isActive?: (() => boolean) | undefined;
  blobCache: BlobCache;
  pdfRasterizer: PdfRasterizer;
  onCommitted: () => void;
  signal?: AbortSignal | undefined;
  fetchImpl?: typeof fetch | undefined;
  promptRange?: ((prompt: PdfRangePromptState) => Promise<number[] | null>) | undefined;
  showNotice?: ((copyId: MediaNoticeId) => void) | undefined;
  createImageBitmapImpl?: ((blob: Blob) => Promise<ImageBitmap>) | undefined;
  onReady?: ((importFiles: (files: readonly File[]) => void) => void) | undefined;
}

const MAX_AUTO_PDF_PAGES = 10;
const PDF_COLUMN_GAP = 24;
const DEFAULT_NOTICE_MS = 5_000;

let uiState: MediaImportUiState = { noticeCopyId: null, pdfPrompt: null };
let noticeTimer: ReturnType<typeof setTimeout> | null = null;
let pendingResolve: ((pages: number[] | null) => void) | null = null;
const uiListeners = new Set<(next: MediaImportUiState) => void>();

function notifyUi(): void {
  const snapshot: MediaImportUiState = { ...uiState };
  for (const listener of uiListeners) listener(snapshot);
}

function clearNoticeTimer(): void {
  if (noticeTimer !== null) {
    clearTimeout(noticeTimer);
    noticeTimer = null;
  }
}

function resolvePendingPrompt(pages: number[] | null): void {
  const resolve = pendingResolve;
  pendingResolve = null;
  resolve?.(pages);
}

/** Subscribe to media import notices and PDF range prompt state; invokes immediately with current state. */
export function subscribeMediaImportUi(listener: (next: MediaImportUiState) => void): () => void {
  uiListeners.add(listener);
  listener({ ...uiState });
  return () => {
    uiListeners.delete(listener);
  };
}

/** Display a transient media import error notice (`role="status"`), auto-dismissed after `durationMs`. */
export function showMediaNotice(copyId: MediaNoticeId, durationMs = DEFAULT_NOTICE_MS): void {
  clearNoticeTimer();
  uiState = { ...uiState, noticeCopyId: copyId };
  notifyUi();
  if (durationMs > 0) {
    noticeTimer = setTimeout(() => {
      noticeTimer = null;
      if (uiState.noticeCopyId === copyId) {
        uiState = { ...uiState, noticeCopyId: null };
        notifyUi();
      }
    }, durationMs);
  }
}

/** Dismiss any currently visible media import notice immediately. */
export function dismissMediaNotice(): void {
  clearNoticeTimer();
  if (uiState.noticeCopyId === null) return;
  uiState = { ...uiState, noticeCopyId: null };
  notifyUi();
}

/** Open the `>10`-page PDF range dialog, resolving any previously open prompt with `null`. */
export function promptPdfRange(prompt: PdfRangePromptState): Promise<number[] | null> {
  resolvePendingPrompt(null);
  return new Promise((resolve) => {
    pendingResolve = resolve;
    uiState = { ...uiState, pdfPrompt: prompt };
    notifyUi();
  });
}

/** Confirm the active PDF range prompt with 0-based page indices. */
export function confirmPdfRange(pages: number[]): void {
  uiState = { ...uiState, pdfPrompt: null };
  notifyUi();
  resolvePendingPrompt(pages);
}

/** Cancel the active PDF range prompt (`null` resolution). */
export function cancelPdfRange(): void {
  uiState = { ...uiState, pdfPrompt: null };
  notifyUi();
  resolvePendingPrompt(null);
}

/** Clear timers, cancel any pending PDF range prompt (`null`), and reset UI state. */
export function resetMediaImportUi(): void {
  clearNoticeTimer();
  const hadState = uiState.noticeCopyId !== null || uiState.pdfPrompt !== null;
  uiState = { noticeCopyId: null, pdfPrompt: null };
  resolvePendingPrompt(null);
  if (hadState) notifyUi();
}

/** Parse 1-based page range string (`"all"`, `"1-3"`, `"2, 4-6"`) via canonical Rust `canvas-client`. */
export function parsePdfPageRange(raw: string, maxPages: number): number[] | null {
  if (!Number.isInteger(maxPages) || maxPages < 1) return null;
  return staticCall<number[] | null>("parse_pdf_page_range", { raw, max_pages: maxPages });
}

/** Clamp raster image natural dimensions to `[24..640]` world units via canonical Rust `canvas-client`. */
export function clampMediaWorldSize(naturalW: number, naturalH: number): { width: number; height: number } {
  return staticCall<{ width: number; height: number }>("clamp_media_world_size", {
    natural_w: naturalW,
    natural_h: naturalH,
  });
}

/** Scale PDF point dimensions to bounded canvas world size via canonical Rust `canvas-client`. */
export function clampPdfPageSize(page: { widthPt: number; heightPt: number } | undefined): {
  width: number;
  height: number;
} {
  return staticCall<{ width: number; height: number }>("clamp_pdf_page_size", {
    width_pt: page?.widthPt ?? Number.NaN,
    height_pt: page?.heightPt ?? Number.NaN,
  });
}

function noticeForUploadStatus(status: number): MediaNoticeId {
  if (status === 413) return "media.import_too_large";
  if (status === 400 || status === 415) return "media.import_unsupported";
  return "media.import_failed";
}

async function decodeImageNaturalSize(
  bytes: Uint8Array,
  mime: MediaMime,
  createBitmapImpl?: (blob: Blob) => Promise<ImageBitmap>,
): Promise<{ width: number; height: number } | null> {
  const createBitmap =
    createBitmapImpl ??
    (typeof globalThis.createImageBitmap === "function" ? globalThis.createImageBitmap.bind(globalThis) : null);
  if (createBitmap) {
    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await createBitmap(new Blob([new Uint8Array(bytes)], { type: mime }));
      if (Number.isFinite(bitmap.width) && Number.isFinite(bitmap.height) && bitmap.width > 0 && bitmap.height > 0) {
        return { width: bitmap.width, height: bitmap.height };
      }
    } catch {
      // Fall through to HTMLImageElement fallback when no explicit test stub was passed.
    } finally {
      bitmap?.close();
    }
  }
  if (createBitmapImpl) return null;
  const html = await decodeHtmlImageSource(bytes, mime);
  if (!html) return null;
  try {
    return { width: html.width, height: html.height };
  } finally {
    html.release();
  }
}

function isContextActive(ctx: MediaImportContext, startBridge: CanvasBridge): boolean {
  return !ctx.signal?.aborted && !ctx.isReadOnly() && ctx.getBridge() === startBridge;
}

async function readValidatedMediaFile(
  file: File,
  notify: (id: MediaNoticeId) => void,
): Promise<{ bytes: Uint8Array; mime: MediaMime } | null> {
  if (file.size === 0) {
    notify("media.import_unsupported");
    return null;
  }
  if (file.size > MAX_BLOB_BYTES) {
    notify("media.import_too_large");
    return null;
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.byteLength === 0) {
    notify("media.import_unsupported");
    return null;
  }
  if (bytes.byteLength > MAX_BLOB_BYTES) {
    notify("media.import_too_large");
    return null;
  }
  const mime = validateMediaMagic(bytes);
  if (!mime) {
    notify("media.import_unsupported");
    return null;
  }
  return { bytes, mime };
}

async function uploadAndSeedBlob(
  bytes: Uint8Array,
  mime: MediaMime,
  ctx: MediaImportContext,
  isActive: () => boolean,
  notify: (id: MediaNoticeId) => void,
): Promise<{ sha256: string; mime: MediaMime } | null> {
  const fetchImpl = ctx.fetchImpl ?? globalThis.fetch.bind(globalThis);
  let response: Response | null = null;
  try {
    response = await fetchImpl(canvasApiUrl("/api/blobs"), {
      method: "POST",
      headers: { "Content-Type": mime },
      body: new Uint8Array(bytes),
    });
  } catch {
    response = null;
  }
  if (!isActive()) return null;
  if (!response?.ok) {
    notify(response ? noticeForUploadStatus(response.status) : "media.import_failed");
    return null;
  }
  let remoteSha: string | null = null;
  try {
    const parsed = (await response.json()) as { sha256?: unknown };
    if (typeof parsed.sha256 === "string") remoteSha = parsed.sha256;
  } catch {
    remoteSha = null;
  }
  const localSha = remoteSha && isActive() ? await computeSha256Hex(bytes) : null;
  if (!isActive()) return null;
  if (!localSha || remoteSha !== localSha) {
    notify("media.import_failed");
    return null;
  }
  await ctx.blobCache.putLocal(localSha, mime, bytes);
  return isActive() ? { sha256: localSha, mime } : null;
}

function resolveFileAnchor(
  anchorScreen: { x: number; y: number } | null,
  index: number,
  ctx: MediaImportContext,
): { x: number; y: number } | null {
  if (anchorScreen) return { x: anchorScreen.x + index * PDF_COLUMN_GAP, y: anchorScreen.y + index * PDF_COLUMN_GAP };
  if (index === 0 || !ctx.getViewportSize) return null;
  const vp = ctx.getViewportSize();
  return { x: vp.width * 0.5 + index * PDF_COLUMN_GAP, y: vp.height * 0.5 + index * PDF_COLUMN_GAP };
}

/** Validate, upload, seed local `BlobCache`, and invoke Rust `create_media` for dropped/pasted files. */
export async function importMediaFiles(
  files: readonly File[],
  anchorScreen: { x: number; y: number } | null,
  ctx: MediaImportContext,
): Promise<void> {
  if (files.length === 0 || ctx.isReadOnly() || ctx.signal?.aborted) return;
  const startBridge = ctx.getBridge();
  if (!startBridge) return;
  const isActive = (): boolean => isContextActive(ctx, startBridge);
  const rawNotify = ctx.showNotice ?? ((id: MediaNoticeId) => showMediaNotice(id));
  const notify = (id: MediaNoticeId): void => {
    if (isActive()) rawNotify(id);
  };
  const commit = (anchor: { x: number; y: number } | null, items: readonly MediaCreateItem[]): void => {
    if (!isActive() || items.length === 0) return;
    const spec = {
      items,
      ...(anchor ? { screen_x: anchor.x, screen_y: anchor.y } : {}),
      gap: PDF_COLUMN_GAP,
      select_created: true,
    };
    try {
      const created = canvasCall<string[] | null>(
        startBridge.canvas,
        "create_media",
        { spec_json: JSON.stringify(spec) },
        null,
      );
      if (!Array.isArray(created) || created.length === 0) {
        notify("media.import_failed");
        return;
      }
      ctx.onCommitted();
    } catch {
      notify("media.import_failed");
    }
  };

  for (const [i, file] of files.entries()) {
    if (!isActive()) break;
    const fileAnchor = resolveFileAnchor(anchorScreen, i, ctx);
    const validated = await readValidatedMediaFile(file, notify);
    if (!isActive()) break;
    if (!validated) continue;
    if (ctx.isGuest()) {
      notify("media.import_failed");
      continue;
    }
    if (validated.mime === "application/pdf") {
      let inspection: Awaited<ReturnType<PdfRasterizer["inspectPdf"]>> | null = null;
      try {
        const res = await ctx.pdfRasterizer.inspectPdf(validated.bytes);
        if (!isActive()) break;
        if (res.pageCount > 0 && res.pages.length > 0) inspection = res;
        else notify("media.import_unsupported");
      } catch {
        notify("media.import_unsupported");
      }
      if (!inspection) continue;
      const selected =
        inspection.pageCount <= MAX_AUTO_PDF_PAGES
          ? Array.from({ length: inspection.pageCount }, (_, idx) => idx)
          : await (ctx.promptRange ?? promptPdfRange)({
              fileName: file.name || "document.pdf",
              pageCount: inspection.pageCount,
            });
      if (!isActive() || !selected?.length) continue;
      const uploaded = await uploadAndSeedBlob(validated.bytes, validated.mime, ctx, isActive, notify);
      if (!uploaded || !isActive()) continue;
      commit(
        fileAnchor,
        selected.map((pageIndex) => {
          const { width, height } = clampPdfPageSize(inspection.pages[pageIndex]);
          return {
            source: { kind: "pdf_page", blob: uploaded.sha256, page_index: pageIndex },
            width,
            height,
            is_locked: false,
          };
        }),
      );
    } else {
      const natural = await decodeImageNaturalSize(validated.bytes, validated.mime, ctx.createImageBitmapImpl);
      if (!isActive()) break;
      if (!natural) {
        notify("media.import_unsupported");
        continue;
      }
      const { width, height } = clampMediaWorldSize(natural.width, natural.height);
      const uploaded = await uploadAndSeedBlob(validated.bytes, validated.mime, ctx, isActive, notify);
      if (!uploaded || !isActive()) continue;
      commit(fileAnchor, [
        { source: { kind: "image", blob: uploaded.sha256, mime: uploaded.mime }, width, height, is_locked: false },
      ]);
    }
  }
}

function extractClipboardFiles(dt: DataTransfer | null): File[] {
  if (!dt) return [];
  if (dt.files.length > 0) return Array.from(dt.files);
  const out: File[] = [];
  for (const item of Array.from(dt.items)) {
    if (item.kind !== "file") continue;
    const file = item.getAsFile();
    if (file) out.push(file);
  }
  return out;
}

/** Attach canvas `dragover`/`drop` and `window` `paste` media import listeners; returns cleanup callback. */
export function attachMediaDropPaste(el: HTMLCanvasElement, opts: MediaImportContext): () => void {
  const abort = new AbortController();
  const { signal } = abort;
  const ctx: MediaImportContext = {
    ...opts,
    getViewportSize: opts.getViewportSize ?? (() => ({ width: el.clientWidth, height: el.clientHeight })),
    signal,
  };

  opts.onReady?.((files) => {
    if (!opts.isReadOnly() && files.length > 0) void importMediaFiles(files, null, ctx);
  });

  el.addEventListener(
    "dragover",
    (e) => {
      const dt = e.dataTransfer;
      if (opts.isReadOnly() || !dt || (dt.files.length === 0 && !Array.from(dt.types).includes("Files"))) return;
      e.preventDefault();
      dt.dropEffect = "copy";
    },
    { signal },
  );

  el.addEventListener(
    "drop",
    (e) => {
      if (opts.isReadOnly()) return;
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length === 0) return;
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      void importMediaFiles(files, { x: e.clientX - rect.left, y: e.clientY - rect.top }, ctx);
    },
    { signal },
  );

  window.addEventListener(
    "paste",
    (e) => {
      if ((opts.isActive && !opts.isActive()) || opts.isReadOnly()) return;
      const active = typeof document !== "undefined" ? document.activeElement : null;
      if (isTypingTarget(e.target) || isTypingTarget(active)) return;
      const files = extractClipboardFiles(e.clipboardData);
      if (files.length > 0) {
        e.preventDefault();
        void importMediaFiles(files, null, ctx);
        return;
      }
      const raw = typeof e.clipboardData?.getData === "function" ? e.clipboardData.getData("text/plain") : "";
      const bareUrl = extractBareHttpUrl(raw);
      const startBridge = opts.getBridge();
      if (!bareUrl || !startBridge) return;
      e.preventDefault();
      pasteBareUrlToCanvas({
        url: bareUrl,
        bridge: startBridge,
        isGuest: opts.isGuest(),
        onCommitted: opts.onCommitted,
        isStillActive: () => isContextActive(ctx, startBridge),
        fetchImpl: opts.fetchImpl,
      });
    },
    { signal },
  );
  return () => abort.abort();
}
