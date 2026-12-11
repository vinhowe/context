// Renderer-side ReviewTransport bridging @context/dev-review over window.sidebar IPC (plain values only).
import type { ReviewImageInput, ReviewPinInput, ReviewTransport } from "@context/dev-review";

function cloneReviewImage(image: ReviewImageInput): ReviewImageInput {
  return {
    bytes: new Uint8Array(image.bytes),
    ext: image.ext,
    ...(image.caption ? { caption: image.caption } : {}),
  };
}

function toPinPayload(input: ReviewPinInput): ReviewPinInput {
  const { image, images, ...rest } = input;
  const raw = images && images.length > 0 ? images : image ? [image] : [];
  return {
    ...rest,
    ...(raw.length > 0 ? { images: raw.map(cloneReviewImage) } : {}),
  };
}

function withCanvasPerfBody(existing: string | undefined): string | undefined {
  const perf = (
    window as Window & { __canvasPerf?: { formatIssueContext?: () => string | null } }
  ).__canvasPerf?.formatIssueContext?.();
  if (!perf) return existing;
  const trimmed = existing?.trimEnd() ?? "";
  if (trimmed.includes("[perf]")) return existing;
  return trimmed ? `${trimmed}\n\n${perf}` : perf;
}

export function createSidebarReviewTransport(): ReviewTransport {
  return {
    load() {
      return window.sidebar.reviewLoad();
    },
    loadBuildSummary(sha, app) {
      return window.sidebar.reviewBuildInfo(sha, app);
    },
    loadPendingUpdate() {
      return window.sidebar.pendingUpdate();
    },
    onPendingUpdateChanged(cb) {
      window.sidebar.onUpdateChanged(cb);
    },
    restartToUpdate() {
      window.sidebar.restartToUpdate();
    },
    createPin(input) {
      const body = withCanvasPerfBody(input.body);
      return window.sidebar.reviewCreate(toPinPayload({ ...input, ...(body ? { body } : {}) }));
    },
    dismissPin(id) {
      return window.sidebar.reviewDismiss(id);
    },
    saveCopy(id, update, meta) {
      return window.sidebar.reviewCopy({
        id,
        status: update.status,
        ...(update.template !== undefined ? { template: update.template } : {}),
        ...(update.variants ? { variants: { ...update.variants } } : {}),
        ...(meta?.app ? { app: meta.app } : {}),
      });
    },
    captureScreenshot(rect) {
      return window.sidebar.reviewCapture(rect);
    },
    async acquireVideoStream() {
      const mediaDevices = navigator.mediaDevices as MediaDevices | undefined;
      if (!mediaDevices || typeof mediaDevices.getDisplayMedia !== "function") return null;
      const stream = await mediaDevices.getDisplayMedia({ video: true, audio: false });
      return { stream, owned: true };
    },
    openTracker(issueId) {
      window.sidebar.openContext({ kind: "issues", ...(issueId ? { issueId } : {}) });
    },
  };
}
