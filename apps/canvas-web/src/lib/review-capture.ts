import {
  createHttpReviewTransport,
  type ReviewCaptureRect,
  type ReviewImageInput,
  type ReviewTransport,
  type ReviewVideoSource,
} from "@context/dev-review";

interface CachedTabStream {
  stream: MediaStream;
  video: HTMLVideoElement;
}

let cachedCapture: CachedTabStream | null = null;

function clearCachedCapture(): void {
  if (!cachedCapture) return;
  for (const track of cachedCapture.stream.getTracks()) track.stop();
  cachedCapture.video.srcObject = null;
  cachedCapture = null;
}

async function requestTabStream(): Promise<CachedTabStream | null> {
  const existing = cachedCapture;
  if (existing?.stream.getVideoTracks().some((t) => t.readyState === "live")) {
    return existing;
  }
  clearCachedCapture();
  const mediaDevices = navigator.mediaDevices as MediaDevices | undefined;
  if (!mediaDevices || typeof mediaDevices.getDisplayMedia !== "function") return null;
  const opts = {
    video: { displaySurface: "browser" },
    audio: false,
    preferCurrentTab: true,
    selfBrowserSurface: "include",
  } as DisplayMediaStreamOptions;
  const stream = await mediaDevices.getDisplayMedia(opts);
  const track = stream.getVideoTracks()[0];
  if (!track) {
    for (const t of stream.getTracks()) t.stop();
    return null;
  }
  track.addEventListener("ended", clearCachedCapture, { once: true });
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  await video.play();
  cachedCapture = { stream, video };
  return cachedCapture;
}

async function ensureTabStream(): Promise<CachedTabStream | null> {
  try {
    return await requestTabStream();
  } catch {
    return null;
  }
}

async function acquireCanvasVideoStream(): Promise<ReviewVideoSource | null> {
  const mediaDevices = navigator.mediaDevices as MediaDevices | undefined;
  if (mediaDevices && typeof mediaDevices.getDisplayMedia === "function") {
    const live = await requestTabStream();
    return live ? { stream: live.stream, owned: false } : null;
  }
  const el = document.querySelector("canvas");
  if (el instanceof HTMLCanvasElement && el.width > 0 && el.height > 0 && typeof el.captureStream === "function") {
    return { stream: el.captureStream(24), owned: true };
  }
  return null;
}

function canvasToPng(canvas: HTMLCanvasElement): Promise<ReviewImageInput | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => {
      if (!blob) return resolve(null);
      void blob.arrayBuffer().then((buf) => resolve({ bytes: new Uint8Array(buf), ext: "png" }));
    }, "image/png");
  });
}

async function grabVideoFrame(video: HTMLVideoElement, rect?: ReviewCaptureRect): Promise<ReviewImageInput | null> {
  await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (vw <= 0 || vh <= 0) return null;
  const scaleX = vw / Math.max(1, window.innerWidth);
  const scaleY = vh / Math.max(1, window.innerHeight);
  const sx = rect ? Math.max(0, Math.round(rect.x * scaleX)) : 0;
  const sy = rect ? Math.max(0, Math.round(rect.y * scaleY)) : 0;
  const sw = rect ? Math.min(vw - sx, Math.max(1, Math.round(rect.width * scaleX))) : vw;
  const sh = rect ? Math.min(vh - sy, Math.max(1, Math.round(rect.height * scaleY))) : vh;
  const out = document.createElement("canvas");
  out.width = sw;
  out.height = sh;
  const ctx = out.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, sw, sh);
  return canvasToPng(out);
}

async function captureCanvasElementFallback(): Promise<ReviewImageInput | null> {
  const el = document.querySelector("canvas");
  if (!(el instanceof HTMLCanvasElement) || el.width === 0 || el.height === 0) return null;
  return canvasToPng(el);
}

async function captureBrowserTab(rect?: ReviewCaptureRect): Promise<ReviewImageInput | null> {
  const live = await ensureTabStream();
  if (live) {
    const frame = await grabVideoFrame(live.video, rect);
    if (frame) return frame;
  }
  return captureCanvasElementFallback();
}

function openIssuesTracker(issueId?: string): void {
  const isTailscale = window.location.hostname.endsWith(".ts.net");
  const base = isTailscale ? `https://${window.location.hostname}:5834` : "http://127.0.0.1:5834";
  const hash = issueId ? `#issues/ready/${encodeURIComponent(issueId)}` : "#issues/ready";
  window.open(`${base}/${hash}`, "context-issues");
}

declare const __BUILD_COMMIT__: string | undefined;
declare const __BUILD_BRANCH__: string | undefined;
declare const __BUILD_DIRTY__: boolean | undefined;

/** Build-time git commit SHA injected by Vite, if available. */
export function canvasBuildCommit(): string | undefined {
  return typeof __BUILD_COMMIT__ === "string" && __BUILD_COMMIT__.length > 0 ? __BUILD_COMMIT__ : undefined;
}

/** Build-time git branch name injected by Vite, if available. */
export function canvasBuildBranch(): string | undefined {
  return typeof __BUILD_BRANCH__ === "string" && __BUILD_BRANCH__.length > 0 ? __BUILD_BRANCH__ : undefined;
}

/** Whether the working tree had uncommitted edits when Vite started. */
export function canvasBuildDirty(): boolean {
  return typeof __BUILD_DIRTY__ === "boolean" && __BUILD_DIRTY__;
}

const CANONICAL_LOCAL_WEB_PORT = "5175";

function isEphemeralLoopbackOrigin(loc: Location): boolean {
  const host = loc.hostname.toLowerCase();
  const isLoopback = host === "127.0.0.1" || host === "localhost";
  return isLoopback && loc.port !== CANONICAL_LOCAL_WEB_PORT;
}

/** Report the running Canvas Web build SHA to context-hub (best-effort, fails silently if unreachable). */
export function reportCanvasDeployment(commit: string, branch?: string): void {
  const clean = commit.trim();
  if (!clean) return;
  const loc = typeof window !== "undefined" ? window.location : null;
  if (loc && isEphemeralLoopbackOrigin(loc)) return;
  const cleanBranch = branch?.trim();
  void fetch("/issues/deployments", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      app: "canvas-web",
      runningSha: clean,
      ...(cleanBranch ? { runningBranch: cleanBranch } : {}),
      ...(loc?.origin ? { origin: loc.origin } : {}),
    }),
  }).catch(() => undefined);
}

function withPerfTelemetryBody(existing: string | undefined): string | undefined {
  const perf = typeof window !== "undefined" ? window.__canvasPerf?.formatIssueContext() : null;
  if (!perf) return existing;
  const trimmed = existing?.trimEnd() ?? "";
  if (trimmed.includes("[perf]")) return existing;
  return trimmed ? `${trimmed}\n\n${perf}` : perf;
}

/** ReviewTransport for Canvas Web with live tab screenshot capture, perf context, and Issues tracker deep-link. */
export function createCanvasReviewTransport(): ReviewTransport {
  const base = createHttpReviewTransport("/__dev/feedback", "/__copy/review");
  return {
    ...base,
    createPin: (input) => {
      const body = withPerfTelemetryBody(input.body);
      return base.createPin({ ...input, ...(body ? { body } : {}) });
    },
    captureScreenshot: captureBrowserTab,
    acquireVideoStream: acquireCanvasVideoStream,
    openTracker: openIssuesTracker,
  };
}
