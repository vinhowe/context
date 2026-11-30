import { computeSha256Hex } from "./blob-cache.ts";
import {
  computeBucketTargetSize,
  computePdfRenderViewport,
  createDefaultCanvas,
  isCancelledError,
  loadDefaultPdfJs,
  type PdfCanvasTarget,
  type PdfDocumentLike,
  type PdfJsModuleLike,
  type PdfPageLike,
  type PdfRenderTaskLike,
} from "./pdf-helpers.ts";

export { computeBucketTargetSize };
export type { PdfCanvasTarget, PdfDocumentLike, PdfJsModuleLike, PdfPageLike, PdfRenderTaskLike };

interface PdfPageDimensions {
  widthPt: number;
  heightPt: number;
}

export interface PdfInspectionResult {
  pageCount: number;
  pages: PdfPageDimensions[];
}

export interface PdfPageBitmapRequest {
  key: string;
  bytes: Uint8Array;
  pageIndex: number;
  targetPxW: number;
  targetPxH: number;
  onReady: (bitmap: ImageBitmap) => void;
  onError: () => void;
}

export interface PdfRasterizerOptions {
  debounceMs?: number | undefined;
  maxTextureDimension2D?: number | undefined;
  maxCachedDocs?: number | undefined;
  maxConcurrentRenders?: number | undefined;
  loadPdfJs?: (() => Promise<PdfJsModuleLike>) | undefined;
  createCanvas?: ((width: number, height: number) => PdfCanvasTarget) | undefined;
  hashBytes?: ((bytes: Uint8Array) => Promise<string>) | undefined;
}

interface PendingRenderJob {
  seq: number;
  timer: ReturnType<typeof setTimeout> | null;
  renderTask: PdfRenderTaskLike | null;
}

interface QueuedRender {
  req: PdfPageBitmapRequest;
  job: PendingRenderJob;
  seq: number;
}

const DEFAULT_DEBOUNCE_MS = 180;
const MAX_PDF_TEXTURE_DIM = 4096;
const DEFAULT_MAX_CACHED_DOCS = 8;
const DEFAULT_MAX_CONCURRENT_RENDERS = 2;

/** Lazy `pdfjs-dist` inspector and debounced zoom-sharp page rasterizer. */
export class PdfRasterizer {
  private readonly debounceMs: number;
  private readonly maxDim: number;
  private readonly maxCachedDocs: number;
  private readonly maxConcurrentRenders: number;
  private readonly loadPdfJs: () => Promise<PdfJsModuleLike>;
  private readonly createCanvas: (width: number, height: number) => PdfCanvasTarget;
  private readonly hashBytes: (bytes: Uint8Array) => Promise<string>;
  private readonly byteHashMemo = new WeakMap<Uint8Array, Promise<string>>();
  private readonly docCache = new Map<string, Promise<PdfDocumentLike>>();
  private readonly pending = new Map<string, PendingRenderJob>();
  private readonly renderQueue: QueuedRender[] = [];
  private activeRenders = 0;
  private pdfJsPromise: Promise<PdfJsModuleLike> | null = null;
  private disposed = false;

  constructor(options: PdfRasterizerOptions = {}) {
    this.debounceMs = Math.max(0, options.debounceMs ?? DEFAULT_DEBOUNCE_MS);
    this.maxDim = Math.max(1, Math.min(MAX_PDF_TEXTURE_DIM, options.maxTextureDimension2D ?? MAX_PDF_TEXTURE_DIM));
    this.maxCachedDocs = Math.max(1, options.maxCachedDocs ?? DEFAULT_MAX_CACHED_DOCS);
    this.maxConcurrentRenders = Math.max(1, Math.floor(options.maxConcurrentRenders ?? DEFAULT_MAX_CONCURRENT_RENDERS));
    this.loadPdfJs = options.loadPdfJs ?? loadDefaultPdfJs;
    this.createCanvas = options.createCanvas ?? createDefaultCanvas;
    this.hashBytes = options.hashBytes ?? computeSha256Hex;
  }

  /** Inspect page count and unscaled point dimensions without detaching `bytes`. */
  async inspectPdf(bytes: Uint8Array): Promise<PdfInspectionResult> {
    if (this.disposed) throw new Error("PdfRasterizer has been disposed");
    const doc = await this.getDocumentForBytes(bytes);
    const pages: PdfPageDimensions[] = [];
    for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
      const page = await doc.getPage(pageNum);
      const vp = page.getViewport({ scale: 1 });
      pages.push({ widthPt: vp.width, heightPt: vp.height });
      page.cleanup?.();
    }
    return { pageCount: doc.numPages, pages };
  }

  /** Schedule debounced rasterization for a 0-based `pageIndex`, cancelling prior pending work for `key`. */
  requestPageBitmap(req: PdfPageBitmapRequest): void {
    if (this.disposed) return;
    if (!Number.isInteger(req.pageIndex) || req.pageIndex < 0 || req.bytes.byteLength === 0) {
      req.onError();
      return;
    }
    const job = this.resetJob(req.key);
    const seq = job.seq;
    job.timer = setTimeout(() => {
      job.timer = null;
      this.enqueueRender(req, job, seq);
    }, this.debounceMs);
  }

  dispose(): void {
    this.disposed = true;
    this.renderQueue.length = 0;
    for (const job of this.pending.values()) {
      if (job.timer !== null) clearTimeout(job.timer);
      this.cancelTask(job.renderTask);
    }
    this.pending.clear();
    for (const docPromise of this.docCache.values()) {
      void docPromise.then((doc) => doc.destroy()).catch(() => undefined);
    }
    this.docCache.clear();
  }

  private resetJob(key: string): PendingRenderJob {
    let job = this.pending.get(key);
    if (!job) {
      job = { seq: 0, timer: null, renderTask: null };
      this.pending.set(key, job);
    }
    job.seq += 1;
    if (job.timer !== null) {
      clearTimeout(job.timer);
      job.timer = null;
    }
    this.cancelTask(job.renderTask);
    job.renderTask = null;
    return job;
  }

  private cancelTask(task: PdfRenderTaskLike | null): void {
    if (!task) return;
    try {
      task.cancel();
    } catch {
      /* ignore cancellation races */
    }
  }

  private async getDocumentForBytes(bytes: Uint8Array): Promise<PdfDocumentLike> {
    const hash = await this.getBytesHash(bytes);
    const existing = this.docCache.get(hash);
    if (existing) {
      this.docCache.delete(hash);
      this.docCache.set(hash, existing);
      return existing;
    }
    const promise = this.loadDocumentCopy(hash, bytes);
    this.docCache.set(hash, promise);
    this.evictOldestDocs();
    return promise;
  }

  private getBytesHash(bytes: Uint8Array): Promise<string> {
    const cached = this.byteHashMemo.get(bytes);
    if (cached) return cached;
    const p = this.hashBytes(bytes);
    this.byteHashMemo.set(bytes, p);
    return p;
  }

  private async loadDocumentCopy(hash: string, bytes: Uint8Array): Promise<PdfDocumentLike> {
    try {
      this.pdfJsPromise ??= this.loadPdfJs();
      const pdfjs = await this.pdfJsPromise;
      // Copy before passing to pdf.js because worker transfer detaches the underlying ArrayBuffer.
      const copy = new Uint8Array(bytes);
      const task = pdfjs.getDocument({ data: copy });
      const doc = await task.promise;
      if (this.disposed) {
        await doc.destroy();
        throw new Error("PdfRasterizer disposed");
      }
      return doc;
    } catch (err: unknown) {
      this.docCache.delete(hash);
      throw err;
    }
  }

  private evictOldestDocs(): void {
    for (const [key, docPromise] of this.docCache) {
      if (this.docCache.size <= this.maxCachedDocs) break;
      this.docCache.delete(key);
      void docPromise.then((doc) => doc.destroy()).catch(() => undefined);
    }
  }

  private isStale(job: PendingRenderJob, seq: number): boolean {
    return this.disposed || job.seq !== seq;
  }

  private enqueueRender(req: PdfPageBitmapRequest, job: PendingRenderJob, seq: number): void {
    if (this.isStale(job, seq)) return;
    this.renderQueue.push({ req, job, seq });
    this.pumpQueue();
  }

  private pumpQueue(): void {
    while (this.activeRenders < this.maxConcurrentRenders && this.renderQueue.length > 0) {
      const next = this.renderQueue.shift();
      if (!next || this.isStale(next.job, next.seq)) continue;
      this.activeRenders += 1;
      void this.executeRender(next.req, next.job, next.seq).finally(() => {
        this.activeRenders = Math.max(0, this.activeRenders - 1);
        this.pumpQueue();
      });
    }
  }

  private async executeRender(req: PdfPageBitmapRequest, job: PendingRenderJob, seq: number): Promise<void> {
    if (this.isStale(job, seq)) return;
    try {
      const doc = await this.getDocumentForBytes(req.bytes);
      if (this.isStale(job, seq)) return;
      if (req.pageIndex + 1 > doc.numPages) {
        req.onError();
        return;
      }
      const page = await doc.getPage(req.pageIndex + 1);
      await this.renderPage(page, req, job, seq);
    } catch (err: unknown) {
      if (this.isStale(job, seq) || isCancelledError(err)) return;
      req.onError();
    }
  }

  private async renderPage(
    page: PdfPageLike,
    req: PdfPageBitmapRequest,
    job: PendingRenderJob,
    seq: number,
  ): Promise<void> {
    let target: PdfCanvasTarget | null = null;
    try {
      if (this.isStale(job, seq)) return;
      const vpInfo = computePdfRenderViewport(page, req.targetPxW, req.targetPxH, this.maxDim);
      if (!vpInfo) {
        req.onError();
        return;
      }
      target = this.createCanvas(vpInfo.pxW, vpInfo.pxH);
      const task = page.renderAtScale({
        canvas: target.canvas,
        canvasContext: target.canvasContext,
        scale: vpInfo.scale,
      });
      job.renderTask = task;
      await task.promise;
      if (job.renderTask === task) job.renderTask = null;
      if (this.isStale(job, seq)) return;
      const bitmap = await target.toImageBitmap();
      if (this.isStale(job, seq)) {
        bitmap.close();
        return;
      }
      req.onReady(bitmap);
    } finally {
      target?.release?.();
      page.cleanup?.();
    }
  }
}
