// Offscreen-canvas cropped area video recorder for @context/dev-review.
import type { ReviewCaptureRect, ReviewImageInput, ReviewVideoSource } from "./transport.ts";

export const MAX_VIDEO_DURATION_MS = 25_000;
export const MIN_VIDEO_RECT_PX = 24;
const VIDEO_FPS = 24;
const MAX_VIDEO_EDGE_PX = 1280;
const VIDEO_BITRATE = 1_800_000;

export interface CropGeometry {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  outW: number;
  outH: number;
}

export interface RecorderFormat {
  mimeType: string;
  ext: "webm" | "mp4";
}

export interface ActiveAreaRecorder {
  stop(): Promise<ReviewImageInput | null>;
  cancel(): void;
}

export interface StartAreaVideoOptions {
  source: ReviewVideoSource;
  rect: ReviewCaptureRect;
  maxDurationMs?: number | undefined;
  onTick?: ((elapsedMs: number) => void) | undefined;
  onAutoStop?: ((clip: ReviewImageInput | null) => void) | undefined;
}

const RECORDER_MIMES: readonly RecorderFormat[] = [
  { mimeType: "video/webm;codecs=vp9", ext: "webm" },
  { mimeType: "video/webm;codecs=vp8", ext: "webm" },
  { mimeType: "video/webm", ext: "webm" },
  { mimeType: "video/mp4;codecs=avc1.42E01E", ext: "mp4" },
  { mimeType: "video/mp4", ext: "mp4" },
];

const toEven = (n: number): number => Math.max(2, Math.floor(n / 2) * 2);

/** Map a CSS-pixel viewport rectangle into clamped source video pixels and even encoder dimensions. */
export function computeCropGeometry(
  rect: ReviewCaptureRect,
  viewport: { width: number; height: number },
  source: { width: number; height: number },
  maxEdge = MAX_VIDEO_EDGE_PX,
): CropGeometry {
  const scaleX = source.width / Math.max(1, viewport.width);
  const scaleY = source.height / Math.max(1, viewport.height);
  const sx = Math.max(0, Math.min(source.width - 2, Math.round(rect.x * scaleX)));
  const sy = Math.max(0, Math.min(source.height - 2, Math.round(rect.y * scaleY)));
  const sw = Math.max(2, Math.min(source.width - sx, Math.round(rect.width * scaleX)));
  const sh = Math.max(2, Math.min(source.height - sy, Math.round(rect.height * scaleY)));
  const downscale = Math.min(1, maxEdge / Math.max(sw, sh));
  return { sx, sy, sw, sh, outW: toEven(sw * downscale), outH: toEven(sh * downscale) };
}

/** Pick the highest-priority MediaRecorder MIME type supported by the current runtime. */
export function pickRecorderFormat(isSupported: (mime: string) => boolean): RecorderFormat | null {
  for (const candidate of RECORDER_MIMES) {
    if (isSupported(candidate.mimeType)) return candidate;
  }
  return null;
}

/** Format a millisecond duration as `m:ss` (e.g. `0:04`). */
export function formatVideoDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins)}:${String(secs).padStart(2, "0")}`;
}

/** Format a byte length into a concise human-readable label (e.g. `1.4 MB`). */
export function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${String(Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** True when the browser runtime supports offscreen-canvas MediaRecorder encoding. */
export function supportsVideoRecording(): boolean {
  if (typeof MediaRecorder === "undefined" || typeof HTMLCanvasElement === "undefined") return false;
  if (typeof HTMLCanvasElement.prototype.captureStream !== "function") return false;
  return pickRecorderFormat((m) => MediaRecorder.isTypeSupported(m)) !== null;
}

/** True when standard browser tab/screen capture via `getDisplayMedia` is exposed. */
export function hasDisplayMediaApi(): boolean {
  if (typeof navigator === "undefined") return false;
  const devices = navigator.mediaDevices as MediaDevices | undefined;
  return typeof devices?.getDisplayMedia === "function";
}

/** Classify a capture error into a concise, user-facing explanation. */
export function describeCaptureError(err: unknown): string {
  if (err instanceof DOMException) {
    if (err.name === "NotAllowedError" || err.name === "AbortError") {
      return "Screen recording permission was cancelled";
    }
    if (err.name === "NotFoundError") return "No capturable screen or window found";
  }
  if (err instanceof Error && err.message) return err.message;
  return "Could not start area video recording";
}

/** Default browser capture stream using `getDisplayMedia({ preferCurrentTab: true })`. */
export async function acquireBrowserDisplayStream(): Promise<ReviewVideoSource> {
  if (!hasDisplayMediaApi()) {
    throw new Error("Video capture is not supported in this browser");
  }
  const opts = {
    video: { displaySurface: "browser" },
    audio: false,
    preferCurrentTab: true,
    selfBrowserSurface: "include",
  } as DisplayMediaStreamOptions;
  const stream = await navigator.mediaDevices.getDisplayMedia(opts);
  return { stream, owned: true };
}

function releaseSource(source: ReviewVideoSource): void {
  if (source.owned === false) return;
  for (const track of source.stream.getTracks()) track.stop();
}

async function prepareSourceVideo(stream: MediaStream): Promise<HTMLVideoElement> {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  await new Promise<void>((resolve, reject) => {
    const onReady = () => {
      cleanup();
      resolve();
    };
    const onErr = () => {
      cleanup();
      reject(new Error("Video capture stream could not start"));
    };
    const cleanup = () => {
      video.removeEventListener("loadedmetadata", onReady);
      video.removeEventListener("error", onErr);
    };
    if (video.readyState >= 1 && video.videoWidth > 0) {
      resolve();
      return;
    }
    video.addEventListener("loadedmetadata", onReady, { once: true });
    video.addEventListener("error", onErr, { once: true });
    void video.play().catch(onErr);
  });
  await video.play().catch(() => undefined);
  return video;
}

function createCroppedCanvas(
  video: HTMLVideoElement,
  rect: ReviewCaptureRect,
): {
  canvas: HTMLCanvasElement;
  drawFrame: () => void;
} {
  const geom = computeCropGeometry(
    rect,
    { width: window.innerWidth, height: window.innerHeight },
    { width: video.videoWidth, height: video.videoHeight },
  );
  const canvas = document.createElement("canvas");
  canvas.width = geom.outW;
  canvas.height = geom.outH;
  const ctx = canvas.getContext("2d");
  const drawFrame = () => {
    if (!ctx || video.readyState < 2) return;
    ctx.drawImage(video, geom.sx, geom.sy, geom.sw, geom.sh, 0, 0, geom.outW, geom.outH);
  };
  drawFrame();
  return { canvas, drawFrame };
}

/** Start recording a cropped viewport rectangle from `opts.source` into a WebM/MP4 buffer. */
export async function startAreaVideoRecording(opts: StartAreaVideoOptions): Promise<ActiveAreaRecorder> {
  const format = pickRecorderFormat((m) => MediaRecorder.isTypeSupported(m));
  if (!format) {
    releaseSource(opts.source);
    throw new Error("Video recording is not supported in this browser");
  }
  const video = await prepareSourceVideo(opts.source.stream).catch((err: unknown) => {
    releaseSource(opts.source);
    throw err;
  });
  const { canvas, drawFrame } = createCroppedCanvas(video, opts.rect);
  const canvasStream = canvas.captureStream(VIDEO_FPS);
  const recorder = new MediaRecorder(canvasStream, { mimeType: format.mimeType, videoBitsPerSecond: VIDEO_BITRATE });
  return bindRecorderLifecycle({ opts, format, video, drawFrame, canvasStream, recorder });
}

interface LifecycleContext {
  opts: StartAreaVideoOptions;
  format: RecorderFormat;
  video: HTMLVideoElement;
  drawFrame: () => void;
  canvasStream: MediaStream;
  recorder: MediaRecorder;
}

async function buildVideoClip(
  chunks: readonly Blob[],
  format: RecorderFormat,
  startedAt: number,
): Promise<ReviewImageInput | null> {
  if (chunks.length === 0) return null;
  const blob = new Blob([...chunks], { type: format.mimeType });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return bytes.byteLength > 0 ? { bytes, ext: format.ext, durationMs: Date.now() - startedAt } : null;
}

function bindRecorderLifecycle(c: LifecycleContext): ActiveAreaRecorder {
  const chunks: Blob[] = [];
  const startedAt = Date.now();
  const maxMs = c.opts.maxDurationMs ?? MAX_VIDEO_DURATION_MS;
  let rafId = 0;
  let settled = false;
  let discarded = false;
  let finalizePromise: Promise<ReviewImageInput | null> | null = null;

  const stopTracks = () => {
    cancelAnimationFrame(rafId);
    clearInterval(timer);
    for (const track of c.canvasStream.getTracks()) track.stop();
    c.video.srcObject = null;
    releaseSource(c.opts.source);
  };

  const pump = () => {
    if (settled) return;
    c.drawFrame();
    rafId = requestAnimationFrame(pump);
  };

  c.recorder.ondataavailable = (ev) => {
    if (ev.data.size > 0) chunks.push(ev.data);
  };

  const finish = (): Promise<ReviewImageInput | null> => {
    if (finalizePromise) return finalizePromise;
    settled = true;
    finalizePromise = new Promise<ReviewImageInput | null>((resolve) => {
      const done = () => {
        stopTracks();
        void (discarded ? Promise.resolve(null) : buildVideoClip(chunks, c.format, startedAt)).then(resolve);
      };
      if (c.recorder.state === "inactive") return done();
      c.recorder.addEventListener("stop", done, { once: true });
      c.recorder.stop();
    });
    return finalizePromise;
  };

  const triggerAutoStop = () => {
    if (!settled) void finish().then((clip) => c.opts.onAutoStop?.(clip));
  };

  const timer = setInterval(() => {
    const elapsed = Date.now() - startedAt;
    c.opts.onTick?.(elapsed);
    if (elapsed >= maxMs) triggerAutoStop();
  }, 200);

  const srcTrack = c.opts.source.stream.getVideoTracks()[0];
  srcTrack?.addEventListener("ended", triggerAutoStop, { once: true });
  c.recorder.start(250);
  rafId = requestAnimationFrame(pump);

  return {
    stop: finish,
    cancel: () => {
      discarded = true;
      srcTrack?.removeEventListener("ended", triggerAutoStop);
      void finish();
    },
  };
}
