import { canvasApiUrl } from "../host-config.ts";
import { staticCall } from "../wasm/client-delegates.ts";
import { type BlobCache, computeSha256Hex, type MediaMime } from "./blob-cache.ts";
import { decodeHtmlImageSource } from "./hdr-image.ts";
import type { MediaNoticeId } from "./media-import-ui.ts";

export const MAX_AUTO_PDF_PAGES = 10;
export const PDF_COLUMN_GAP = 24;

export interface WorldPoint {
  x: number;
  y: number;
}

type MediaCreateSource =
  { kind: "image"; blob: string; mime: MediaMime } | { kind: "pdf_page"; blob: string; page_index: number };

export interface MediaCreateItem {
  source: MediaCreateSource;
  width: number;
  height: number;
  is_locked: false;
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
