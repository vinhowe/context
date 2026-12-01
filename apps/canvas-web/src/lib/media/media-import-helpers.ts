import { canvasApiUrl } from "../host-config.ts";
import type { CanvasBridge } from "../wasm/bridge.ts";
import { type BlobCache, computeSha256Hex, type MediaMime } from "./blob-cache.ts";
import { decodeHtmlImageSource } from "./hdr-image.ts";
import type { MediaNoticeId } from "./media-import-ui.ts";

export const MAX_AUTO_PDF_PAGES = 10;
export const PDF_COLUMN_GAP = 24;

const MIN_IMAGE_SIDE = 24;
const MAX_IMAGE_SIDE = 640;
const PDF_PT_TO_WORLD = 0.75;
const PDF_MIN_WORLD_W = 160;
const PDF_MAX_WORLD_W = 560;
const PDF_MIN_WORLD_H = 24;
const DEFAULT_PDF_PT_W = 612;
const DEFAULT_PDF_PT_H = 792;
const RANGE_TOKEN_RE = /^(\d+)(?:\s*-\s*(\d+))?$/;

let lastZMs = 0;
let lastZSeq = 0;
let localIdCounter = 0;

export interface WorldPoint {
  x: number;
  y: number;
}

interface WorldRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PdfPagePlacement {
  pageIndex: number;
  bounds: WorldRect;
}

export type MediaNodePayload =
  | { kind: "image"; sha256: string; mime: MediaMime; bounds: WorldRect }
  | { kind: "pdf_page"; sha256: string; pageIndex: number; bounds: WorldRect };

function parseRangeToken(token: string, maxPages: number, out: Set<number>): boolean {
  const match = RANGE_TOKEN_RE.exec(token);
  if (!match?.[1]) return false;
  const start = Number(match[1]);
  const end = match[2] !== undefined ? Number(match[2]) : start;
  if (!Number.isInteger(start) || !Number.isInteger(end)) return false;
  if (start < 1 || end < start || end > maxPages) return false;
  for (let p = start; p <= end; p++) {
    out.add(p - 1);
  }
  return true;
}

/** Parse 1-based page range string (`"all"`, `"1-3"`, `"2, 4-6"`) into sorted unique 0-based indices, or `null`. */
export function parsePdfPageRange(raw: string, maxPages: number): number[] | null {
  if (!Number.isInteger(maxPages) || maxPages < 1) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.toLowerCase() === "all") {
    return Array.from({ length: maxPages }, (_, idx) => idx);
  }
  const pages = new Set<number>();
  for (const part of trimmed.split(",")) {
    const token = part.trim();
    if (!token || !parseRangeToken(token, maxPages, pages)) return null;
  }
  return pages.size > 0 ? [...pages].sort((a, b) => a - b) : null;
}

/** Clamp raster image natural dimensions to `[24..640]` world units while preserving aspect ratio. */
export function clampMediaWorldSize(naturalW: number, naturalH: number): { width: number; height: number } {
  if (!Number.isFinite(naturalW) || !Number.isFinite(naturalH) || naturalW <= 0 || naturalH <= 0) {
    return { width: 320, height: 240 };
  }
  let width = naturalW;
  let height = naturalH;
  const maxSide = Math.max(width, height);
  if (maxSide > MAX_IMAGE_SIDE) {
    const scale = MAX_IMAGE_SIDE / maxSide;
    width *= scale;
    height *= scale;
  }
  const minSide = Math.min(width, height);
  if (minSide < MIN_IMAGE_SIDE) {
    const scale = MIN_IMAGE_SIDE / minSide;
    width = Math.min(MAX_IMAGE_SIDE, width * scale);
    height = Math.min(MAX_IMAGE_SIDE, height * scale);
  }
  return { width, height };
}

function clampPdfPageSize(page: { widthPt: number; heightPt: number } | undefined): { width: number; height: number } {
  const valid =
    page !== undefined &&
    Number.isFinite(page.widthPt) &&
    page.widthPt > 0 &&
    Number.isFinite(page.heightPt) &&
    page.heightPt > 0;
  const widthPt = valid ? page.widthPt : DEFAULT_PDF_PT_W;
  const heightPt = valid ? page.heightPt : DEFAULT_PDF_PT_H;
  const width = Math.min(PDF_MAX_WORLD_W, Math.max(PDF_MIN_WORLD_W, widthPt * PDF_PT_TO_WORLD));
  const height = Math.max(PDF_MIN_WORLD_H, width * (heightPt / widthPt));
  return { width, height };
}

/** Compute vertical column placements stacked downward with `PDF_COLUMN_GAP`, centered on `anchorWorld`. */
export function computePdfPageBounds(
  pages: readonly { widthPt: number; heightPt: number }[],
  selectedIndices: readonly number[],
  anchorWorld: WorldPoint,
): PdfPagePlacement[] {
  const sizes = selectedIndices.map((pageIndex) => ({
    pageIndex,
    ...clampPdfPageSize(pages[pageIndex]),
  }));
  const first = sizes[0];
  if (!first) return [];
  let curY = anchorWorld.y - first.height * 0.5;
  return sizes.map((entry) => {
    const bounds: WorldRect = {
      x: anchorWorld.x - entry.width * 0.5,
      y: curY,
      width: entry.width,
      height: entry.height,
    };
    curY += entry.height + PDF_COLUMN_GAP;
    return { pageIndex: entry.pageIndex, bounds };
  });
}

/** Convert screen-local coordinates (CSS px relative to canvas top-left) to world coordinates. */
export function screenToWorldPoint(bridge: CanvasBridge, screen: WorldPoint): WorldPoint {
  const zoom = Math.min(Math.max(bridge.canvas.cameraZoom(), 0.02), 32.0);
  return {
    x: bridge.canvas.cameraOriginX() + screen.x / zoom,
    y: bridge.canvas.cameraOriginY() + screen.y / zoom,
  };
}

/** Generate a strictly monotonic `"a000000z..."` `z_order` sorting above `"0..."` sections and below `"a000001"` annotations. */
function nextMediaZOrder(): string {
  const now = Date.now();
  if (now > lastZMs) {
    lastZMs = now;
    lastZSeq = 0;
  } else {
    lastZSeq += 1;
  }
  return `a000000z${String(lastZMs).padStart(13, "0")}${String(lastZSeq).padStart(6, "0")}`;
}

function nextMediaNodeId(): string {
  localIdCounter += 1;
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `media-${crypto.randomUUID()}`;
  }
  return `media-${Date.now().toString(36)}-${localIdCounter.toString(36)}`;
}

function toSerializedMediaNode(item: MediaNodePayload): Record<string, unknown> {
  const source =
    item.kind === "image"
      ? { kind: "image", blob: item.sha256, mime: item.mime }
      : { kind: "pdf_page", blob: item.sha256, page_index: item.pageIndex };
  return {
    id: nextMediaNodeId(),
    parent: null,
    bounds: item.bounds,
    rotation_rad: 0,
    z_order: nextMediaZOrder(),
    kind: {
      type: "media",
      source,
      is_locked: false,
    },
  };
}

/** Build serialized `Command::CreateNode` or `Command::ReplaceNodes` JSON for unlocked `NodeKind::Media` nodes. */
export function buildMediaDispatchJson(items: readonly MediaNodePayload[]): string {
  if (items.length === 1 && items[0]) {
    return JSON.stringify({
      cmd: "create_node",
      node: toSerializedMediaNode(items[0]),
      agent_turn: null,
    });
  }
  return JSON.stringify({
    cmd: "replace_nodes",
    remove: [],
    insert: items.map(toSerializedMediaNode),
    agent_turn: null,
  });
}

export interface UploadMediaArgs {
  bytes: Uint8Array;
  mime: MediaMime;
  blobCache: BlobCache;
  fetchImpl: typeof fetch;
  showNotice: (id: MediaNoticeId) => void;
  isActive?: () => boolean;
}

function noticeForUploadStatus(status: number): MediaNoticeId {
  if (status === 413) return "media.import_too_large";
  if (status === 400 || status === 415) return "media.import_unsupported";
  return "media.import_failed";
}

async function postMediaBlob(fetchImpl: typeof fetch, bytes: Uint8Array, mime: MediaMime): Promise<Response | null> {
  try {
    return await fetchImpl(canvasApiUrl("/api/blobs"), {
      method: "POST",
      headers: { "Content-Type": mime },
      body: new Uint8Array(bytes),
    });
  } catch {
    return null;
  }
}

async function readUploadSha(response: Response): Promise<string | null> {
  try {
    const parsed = (await response.json()) as { sha256?: unknown };
    return typeof parsed.sha256 === "string" ? parsed.sha256 : null;
  } catch {
    return null;
  }
}

async function verifyAndSeedUploadedBlob(
  args: UploadMediaArgs,
  response: Response,
  isActive: () => boolean,
): Promise<{ sha256: string; mime: MediaMime } | null> {
  const remoteSha = await readUploadSha(response);
  const localSha = remoteSha && isActive() ? await computeSha256Hex(args.bytes) : null;
  if (!isActive()) return null;
  if (!localSha || remoteSha !== localSha) {
    args.showNotice("media.import_failed");
    return null;
  }
  await args.blobCache.putLocal(localSha, args.mime, args.bytes);
  return isActive() ? { sha256: localSha, mime: args.mime } : null;
}

/** Upload bytes to `POST /api/blobs`, verify returned `sha256`, and seed `BlobCache.putLocal`. */
export async function uploadAndSeedMediaBlob(
  args: UploadMediaArgs,
): Promise<{ sha256: string; mime: MediaMime } | null> {
  const isActive = () => args.isActive?.() ?? true;
  const response = await postMediaBlob(args.fetchImpl, args.bytes, args.mime);
  if (!isActive()) return null;
  if (!response?.ok) {
    args.showNotice(response ? noticeForUploadStatus(response.status) : "media.import_failed");
    return null;
  }
  return verifyAndSeedUploadedBlob(args, response, isActive);
}

async function tryDecodeBitmapSize(
  bytes: Uint8Array,
  mime: MediaMime,
  createBitmap: (blob: Blob) => Promise<ImageBitmap>,
): Promise<{ width: number; height: number } | null> {
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createBitmap(new Blob([new Uint8Array(bytes)], { type: mime }));
    if (Number.isFinite(bitmap.width) && Number.isFinite(bitmap.height) && bitmap.width > 0 && bitmap.height > 0) {
      return { width: bitmap.width, height: bitmap.height };
    }
    return null;
  } catch {
    return null;
  } finally {
    bitmap?.close();
  }
}

/** Decode image natural dimensions via `createImageBitmap` (with `HTMLImageElement` fallback for HDR/AVIF). */
export async function decodeImageNaturalSize(
  bytes: Uint8Array,
  mime: MediaMime,
  createBitmapImpl?: (blob: Blob) => Promise<ImageBitmap>,
): Promise<{ width: number; height: number } | null> {
  const createBitmap =
    createBitmapImpl ??
    (typeof globalThis.createImageBitmap === "function" ? globalThis.createImageBitmap.bind(globalThis) : null);
  if (createBitmap) {
    const size = await tryDecodeBitmapSize(bytes, mime, createBitmap);
    if (size) return size;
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
