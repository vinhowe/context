import { isTypingTarget } from "../pointer-modifiers.ts";
import { extractBareHttpUrl, pasteBareUrlToCanvas } from "../link-unfurl.ts";
import type { CanvasBridge } from "../wasm/bridge.ts";
import { canvasCall } from "../wasm/client-delegates.ts";
import { type BlobCache, MAX_BLOB_BYTES, type MediaMime, validateMediaMagic } from "./blob-cache.ts";
import {
  clampMediaWorldSize,
  clampPdfPageSize,
  decodeImageNaturalSize,
  MAX_AUTO_PDF_PAGES,
  type MediaCreateItem,
  PDF_COLUMN_GAP,
  uploadAndSeedMediaBlob,
  type WorldPoint,
} from "./media-import-helpers.ts";
import { type MediaNoticeId, type PdfRangePromptState, promptPdfRange, showMediaNotice } from "./media-import-ui.ts";
import type { PdfRasterizer } from "./pdf-rasterizer.ts";

export interface AttachMediaDropPasteOptions {
  getBridge: () => CanvasBridge | null;
  isReadOnly: () => boolean;
  isGuest: () => boolean;
  isActive?: (() => boolean) | undefined;
  blobCache: BlobCache;
  pdfRasterizer: PdfRasterizer;
  onCommitted: () => void;
  fetchImpl?: typeof fetch | undefined;
  onReady?: ((importFiles: (files: readonly File[]) => void) => void) | undefined;
}

export interface MediaImportContext {
  getBridge: () => CanvasBridge | null;
  getViewportSize: () => { width: number; height: number };
  isReadOnly: () => boolean;
  isGuest: () => boolean;
  blobCache: BlobCache;
  pdfRasterizer: PdfRasterizer;
  onCommitted: () => void;
  signal?: AbortSignal | undefined;
  fetchImpl?: typeof fetch | undefined;
  promptRange?: ((prompt: PdfRangePromptState) => Promise<number[] | null>) | undefined;
  showNotice?: ((copyId: MediaNoticeId) => void) | undefined;
  createImageBitmapImpl?: ((blob: Blob) => Promise<ImageBitmap>) | undefined;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) return false;
  return isTypingTarget(target) || target.closest("[contenteditable='true'], [contenteditable='']") !== null;
}

function hasFileTransfer(dt: DataTransfer | null): boolean {
  if (!dt) return false;
  if (dt.files.length > 0) return true;
  return Array.from(dt.types).includes("Files");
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

function isContextActive(ctx: MediaImportContext, startBridge: CanvasBridge): boolean {
  return !ctx.signal?.aborted && !ctx.isReadOnly() && ctx.getBridge() === startBridge;
}

function commitMediaItems(args: SingleImportArgs, items: readonly MediaCreateItem[]): void {
  if (!isContextActive(args.ctx, args.startBridge) || items.length === 0) return;
  const spec = {
    items,
    ...(args.anchorScreen ? { screen_x: args.anchorScreen.x, screen_y: args.anchorScreen.y } : {}),
    gap: PDF_COLUMN_GAP,
    select_created: true,
  };
  try {
    const created = canvasCall<string[] | null>(
      args.startBridge.canvas,
      "create_media",
      { spec_json: JSON.stringify(spec) },
      null,
    );
    if (!Array.isArray(created) || created.length === 0) {
      args.notify("media.import_failed");
      return;
    }
    args.ctx.onCommitted();
  } catch {
    args.notify("media.import_failed");
  }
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

interface SingleImportArgs {
  file: File;
  bytes: Uint8Array;
  mime: MediaMime;
  anchorScreen: WorldPoint | null;
  startBridge: CanvasBridge;
  ctx: MediaImportContext;
  fetchImpl: typeof fetch;
  notify: (id: MediaNoticeId) => void;
}

function uploadForActiveContext(args: SingleImportArgs): Promise<{ sha256: string; mime: MediaMime } | null> {
  const isActive = () => isContextActive(args.ctx, args.startBridge);
  return uploadAndSeedMediaBlob({
    bytes: args.bytes,
    mime: args.mime,
    blobCache: args.ctx.blobCache,
    fetchImpl: args.fetchImpl,
    showNotice: (id) => {
      if (isActive()) args.notify(id);
    },
    isActive,
  });
}

async function importSingleImage(args: SingleImportArgs): Promise<void> {
  const natural = await decodeImageNaturalSize(args.bytes, args.mime, args.ctx.createImageBitmapImpl);
  if (!isContextActive(args.ctx, args.startBridge)) return;
  if (!natural) {
    args.notify("media.import_unsupported");
    return;
  }
  const { width, height } = clampMediaWorldSize(natural.width, natural.height);
  const uploaded = await uploadForActiveContext(args);
  if (!uploaded || !isContextActive(args.ctx, args.startBridge)) return;
  const item: MediaCreateItem = {
    source: { kind: "image", blob: uploaded.sha256, mime: uploaded.mime },
    width,
    height,
    is_locked: false,
  };
  commitMediaItems(args, [item]);
}

async function selectPdfPages(fileName: string, pageCount: number, ctx: MediaImportContext): Promise<number[] | null> {
  if (pageCount <= MAX_AUTO_PDF_PAGES) {
    return Array.from({ length: pageCount }, (_, i) => i);
  }
  const prompt = ctx.promptRange ?? promptPdfRange;
  return prompt({ fileName: fileName || "document.pdf", pageCount });
}

async function inspectValidPdf(
  args: SingleImportArgs,
): Promise<Awaited<ReturnType<PdfRasterizer["inspectPdf"]>> | null> {
  try {
    const inspection = await args.ctx.pdfRasterizer.inspectPdf(args.bytes);
    if (!isContextActive(args.ctx, args.startBridge)) return null;
    if (inspection.pageCount > 0 && inspection.pages.length > 0) return inspection;
    args.notify("media.import_unsupported");
    return null;
  } catch {
    args.notify("media.import_unsupported");
    return null;
  }
}

async function importSinglePdf(args: SingleImportArgs): Promise<void> {
  const inspection = await inspectValidPdf(args);
  if (!inspection) return;
  const selected = await selectPdfPages(args.file.name, inspection.pageCount, args.ctx);
  if (!isContextActive(args.ctx, args.startBridge) || !selected?.length) return;

  const uploaded = await uploadForActiveContext(args);
  if (!uploaded || !isContextActive(args.ctx, args.startBridge)) return;
  const items: MediaCreateItem[] = selected.map((pageIndex) => {
    const { width, height } = clampPdfPageSize(inspection.pages[pageIndex]);
    return {
      source: { kind: "pdf_page", blob: uploaded.sha256, page_index: pageIndex },
      width,
      height,
      is_locked: false,
    };
  });
  commitMediaItems(args, items);
}

async function processMediaFile(
  file: File,
  anchorScreen: WorldPoint | null,
  startBridge: CanvasBridge,
  ctx: MediaImportContext,
): Promise<boolean> {
  const rawNotify = ctx.showNotice ?? ((id: MediaNoticeId) => showMediaNotice(id));
  const notify = (id: MediaNoticeId) => {
    if (isContextActive(ctx, startBridge)) rawNotify(id);
  };
  const fetchImpl = ctx.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const validated = await readValidatedMediaFile(file, notify);
  if (!isContextActive(ctx, startBridge)) return false;
  if (!validated) return true;
  if (ctx.isGuest()) {
    notify("media.import_failed");
    return true;
  }
  const args: SingleImportArgs = {
    file,
    bytes: validated.bytes,
    mime: validated.mime,
    anchorScreen,
    startBridge,
    ctx,
    fetchImpl,
    notify,
  };
  if (validated.mime === "application/pdf") {
    await importSinglePdf(args);
  } else {
    await importSingleImage(args);
  }
  return isContextActive(ctx, startBridge);
}

function resolveFileAnchor(anchorScreen: WorldPoint | null, index: number, ctx: MediaImportContext): WorldPoint | null {
  if (anchorScreen) {
    return { x: anchorScreen.x + index * PDF_COLUMN_GAP, y: anchorScreen.y + index * PDF_COLUMN_GAP };
  }
  if (index === 0) return null;
  const vp = ctx.getViewportSize();
  return { x: vp.width * 0.5 + index * PDF_COLUMN_GAP, y: vp.height * 0.5 + index * PDF_COLUMN_GAP };
}

/** Validate, upload, seed local `BlobCache`, and invoke Rust `create_media` for dropped/pasted files. */
export async function importMediaFiles(
  files: readonly File[],
  anchorScreen: WorldPoint | null,
  ctx: MediaImportContext,
): Promise<void> {
  if (files.length === 0 || ctx.isReadOnly() || ctx.signal?.aborted) return;
  const startBridge = ctx.getBridge();
  if (!startBridge) return;

  for (const [i, file] of files.entries()) {
    if (!isContextActive(ctx, startBridge)) break;
    const fileAnchor = resolveFileAnchor(anchorScreen, i, ctx);
    if (!(await processMediaFile(file, fileAnchor, startBridge, ctx))) break;
  }
}

function tryPasteBareUrl(e: ClipboardEvent, opts: AttachMediaDropPasteOptions, ctx: MediaImportContext): void {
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
}

function handleWindowPaste(e: ClipboardEvent, opts: AttachMediaDropPasteOptions, ctx: MediaImportContext): void {
  if ((opts.isActive && !opts.isActive()) || opts.isReadOnly()) return;
  const active = typeof document !== "undefined" ? document.activeElement : null;
  if (isEditableTarget(e.target) || isEditableTarget(active)) return;
  const files = extractClipboardFiles(e.clipboardData);
  if (files.length > 0) {
    e.preventDefault();
    void importMediaFiles(files, null, ctx);
    return;
  }
  tryPasteBareUrl(e, opts, ctx);
}

/** Attach canvas `dragover`/`drop` and `window` `paste` media import listeners; returns cleanup callback. */
export function attachMediaDropPaste(el: HTMLCanvasElement, opts: AttachMediaDropPasteOptions): () => void {
  const abort = new AbortController();
  const { signal } = abort;
  const ctx: MediaImportContext = {
    getBridge: opts.getBridge,
    getViewportSize: () => ({ width: el.clientWidth, height: el.clientHeight }),
    isReadOnly: opts.isReadOnly,
    isGuest: opts.isGuest,
    blobCache: opts.blobCache,
    pdfRasterizer: opts.pdfRasterizer,
    onCommitted: opts.onCommitted,
    signal,
    fetchImpl: opts.fetchImpl,
  };

  opts.onReady?.((files) => {
    if (!opts.isReadOnly() && files.length > 0) void importMediaFiles(files, null, ctx);
  });

  el.addEventListener(
    "dragover",
    (e) => {
      if (opts.isReadOnly() || !hasFileTransfer(e.dataTransfer)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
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

  window.addEventListener("paste", (e) => handleWindowPaste(e, opts, ctx), { signal });
  return () => abort.abort();
}
