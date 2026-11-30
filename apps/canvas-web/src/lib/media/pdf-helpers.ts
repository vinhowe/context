interface PdfViewportLike {
  readonly width: number;
  readonly height: number;
}

export interface PdfRenderTaskLike {
  readonly promise: Promise<unknown>;
  cancel(): void;
}

export interface PdfPageLike {
  getViewport(params: { scale: number }): PdfViewportLike;
  renderAtScale(params: {
    canvas: HTMLCanvasElement | null;
    canvasContext?: CanvasRenderingContext2D | undefined;
    scale: number;
  }): PdfRenderTaskLike;
  cleanup?: (() => unknown) | undefined;
}

export interface PdfDocumentLike {
  readonly numPages: number;
  getPage(pageNumber: number): Promise<PdfPageLike>;
  destroy(): Promise<void> | void;
}

export interface PdfJsModuleLike {
  getDocument(src: { data: Uint8Array }): { promise: Promise<PdfDocumentLike>; destroy?: () => Promise<void> | void };
}

export interface PdfCanvasTarget {
  canvas: HTMLCanvasElement | null;
  canvasContext?: CanvasRenderingContext2D | undefined;
  toImageBitmap(): Promise<ImageBitmap>;
  release?: (() => void) | undefined;
}

const MAX_PDF_TEXTURE_DIM = 4096;
const RESOLUTION_BUCKETS = [128, 256, 512, 1024, 1536, 2048, 3072, 4096];

/** Quantize requested pixel size to a stable resolution bucket clamped to `maxDim`. */
export function computeBucketTargetSize(
  targetPxW: number,
  targetPxH: number,
  maxDim = MAX_PDF_TEXTURE_DIM,
): { width: number; height: number } {
  const limit = Math.max(1, Math.min(MAX_PDF_TEXTURE_DIM, Math.floor(maxDim)));
  const reqW = Math.max(1, Number.isFinite(targetPxW) ? targetPxW : 1);
  const reqH = Math.max(1, Number.isFinite(targetPxH) ? targetPxH : 1);
  const maxReq = Math.max(reqW, reqH);
  const bucketRaw = RESOLUTION_BUCKETS.find((b) => b >= maxReq) ?? limit;
  const bucket = Math.min(limit, bucketRaw);
  const scale = bucket / maxReq;
  return {
    width: Math.max(1, Math.min(limit, Math.round(reqW * scale))),
    height: Math.max(1, Math.min(limit, Math.round(reqH * scale))),
  };
}

export async function loadDefaultPdfJs(): Promise<PdfJsModuleLike> {
  const [pdfjs, workerMod] = await Promise.all([
    import("pdfjs-dist"),
    import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = workerMod.default;
  return {
    getDocument: (src) => {
      const task = pdfjs.getDocument(src);
      return {
        promise: task.promise.then((doc) => ({
          numPages: doc.numPages,
          getPage: async (pageNumber: number): Promise<PdfPageLike> => {
            const page = await doc.getPage(pageNumber);
            return {
              getViewport: (params) => page.getViewport(params),
              renderAtScale: (params) =>
                page.render({
                  canvas: params.canvas,
                  canvasContext: params.canvasContext,
                  viewport: page.getViewport({ scale: params.scale }),
                }),
              cleanup: () => page.cleanup(),
            };
          },
          destroy: () => task.destroy(),
        })),
        destroy: () => task.destroy(),
      };
    },
  };
}

export function createDefaultCanvas(width: number, height: number): PdfCanvasTarget {
  if (typeof document !== "undefined") {
    const el = document.createElement("canvas");
    el.width = width;
    el.height = height;
    const ctx = el.getContext("2d", { alpha: false });
    if (!ctx) {
      el.width = 0;
      el.height = 0;
      throw new Error("Failed to acquire 2D canvas context for PDF rasterization");
    }
    const release = (): void => {
      el.width = 0;
      el.height = 0;
    };
    return {
      canvas: el,
      canvasContext: ctx,
      toImageBitmap: async () => {
        try {
          return await globalThis.createImageBitmap(el);
        } finally {
          release();
        }
      },
      release,
    };
  }
  if (typeof OffscreenCanvas !== "undefined") {
    const offscreen = new OffscreenCanvas(width, height);
    const ctx = offscreen.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("Failed to acquire OffscreenCanvas 2D context");
    return {
      canvas: null,
      canvasContext: ctx as unknown as CanvasRenderingContext2D,
      toImageBitmap: () => Promise.resolve(offscreen.transferToImageBitmap()),
    };
  }
  throw new Error("No 2D canvas implementation available for PDF rasterization");
}

export function isCancelledError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const name = (err as { name?: unknown }).name;
  return name === "RenderingCancelledException" || name === "AbortException";
}

export function computePdfRenderViewport(
  page: PdfPageLike,
  targetPxW: number,
  targetPxH: number,
  maxDim: number,
): { scale: number; pxW: number; pxH: number } | null {
  const baseVp = page.getViewport({ scale: 1 });
  if (baseVp.width <= 0 || baseVp.height <= 0) return null;
  const bucket = computeBucketTargetSize(targetPxW, targetPxH, maxDim);
  const scale = Math.min(bucket.width / baseVp.width, bucket.height / baseVp.height);
  const viewport = page.getViewport({ scale });
  return {
    scale,
    pxW: Math.max(1, Math.min(maxDim, Math.ceil(viewport.width))),
    pxH: Math.max(1, Math.min(maxDim, Math.ceil(viewport.height))),
  };
}
