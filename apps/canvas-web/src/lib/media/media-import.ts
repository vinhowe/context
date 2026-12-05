import { isTypingTarget } from "../pointer-modifiers.ts";
import { canvasCall } from "../wasm/client-delegates.ts";
import type { CanvasBridge } from "../wasm/bridge.ts";
import { type BlobCache, MAX_BLOB_BYTES, type MediaMime, validateMediaMagic } from "./blob-cache.ts";
import {
  buildMediaDispatchJson,
  clampMediaWorldSize,
  computePdfPageBounds,
  decodeImageNaturalSize,
  MAX_AUTO_PDF_PAGES,
  type MediaNodePayload,
  PDF_COLUMN_GAP,
  screenToWorldPoint,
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

function commitMediaPayloads(
  startBridge: CanvasBridge,
  ctx: MediaImportContext,
  payloads: readonly MediaNodePayload[],
  notify: (id: MediaNoticeId) => void,
): void {
  if (!isContextActive(ctx, startBridge) || payloads.length === 0) return;
  try {
    const ok = canvasCall<boolean>(
      startBridge.canvas,
      "dispatch",
      { command_json: buildMediaDispatchJson(payloads) },
      false,
    );
    if (!ok) {
      notify("media.import_failed");
      return;
    }
    ctx.onCommitted();
  } catch {
    notify("media.import_failed");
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
  anchorWorld: WorldPoint;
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
  const payload: MediaNodePayload = {
    kind: "image",
    sha256: uploaded.sha256,
    mime: uploaded.mime,
    bounds: {
      x: args.anchorWorld.x - width * 0.5,
      y: args.anchorWorld.y - height * 0.5,
      width,
      height,
    },
  };
  commitMediaPayloads(args.startBridge, args.ctx, [payload], args.notify);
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
  const placements = computePdfPageBounds(inspection.pages, selected, args.anchorWorld);
  const payloads: MediaNodePayload[] = placements.map((p) => ({
    kind: "pdf_page",
    sha256: uploaded.sha256,
    pageIndex: p.pageIndex,
    bounds: p.bounds,
  }));
  commitMediaPayloads(args.startBridge, args.ctx, payloads, args.notify);
}

async function processMediaFile(
  file: File,
  anchorWorld: WorldPoint,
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
    anchorWorld,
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

function resolveBaseWorld(
  startBridge: CanvasBridge,
  anchorScreen: WorldPoint | null,
  ctx: MediaImportContext,
): WorldPoint {
  if (anchorScreen) return screenToWorldPoint(startBridge, anchorScreen);
  const vp = ctx.getViewportSize();
  return screenToWorldPoint(startBridge, { x: vp.width * 0.5, y: vp.height * 0.5 });
}

/** Validate, upload, seed local `BlobCache`, and dispatch `NodeKind::Media` commands for dropped/pasted files. */
export async function importMediaFiles(
  files: readonly File[],
  anchorScreen: WorldPoint | null,
  ctx: MediaImportContext,
): Promise<void> {
  if (files.length === 0 || ctx.isReadOnly() || ctx.signal?.aborted) return;
  const startBridge = ctx.getBridge();
  if (!startBridge) return;
  const baseWorld = resolveBaseWorld(startBridge, anchorScreen, ctx);

  for (const [i, file] of files.entries()) {
    if (!isContextActive(ctx, startBridge)) break;
    const anchorWorld: WorldPoint = { x: baseWorld.x + i * PDF_COLUMN_GAP, y: baseWorld.y + i * PDF_COLUMN_GAP };
    if (!(await processMediaFile(file, anchorWorld, startBridge, ctx))) break;
  }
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

  window.addEventListener(
    "paste",
    (e) => {
      if ((opts.isActive && !opts.isActive()) || opts.isReadOnly()) return;
      const active = typeof document !== "undefined" ? document.activeElement : null;
      if (isEditableTarget(e.target) || isEditableTarget(active)) return;
      const files = extractClipboardFiles(e.clipboardData);
      if (files.length === 0) return;
      e.preventDefault();
      void importMediaFiles(files, null, ctx);
    },
    { signal },
  );

  return () => abort.abort();
}
