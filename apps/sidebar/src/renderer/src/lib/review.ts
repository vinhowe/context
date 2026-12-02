// Renderer-side ReviewTransport bridging @context/dev-review over window.sidebar IPC (plain values only).
import type { ReviewImageInput, ReviewPinInput, ReviewTransport } from "@context/dev-review";
import type { ReviewPinCreate, ReviewPinImage } from "$shared/ipc";

function cloneReviewImage(image: ReviewImageInput | undefined): ReviewPinImage | undefined {
  if (!image) return undefined;
  return {
    bytes: new Uint8Array(image.bytes),
    ext: image.ext,
    ...(image.caption ? { caption: image.caption } : {}),
  };
}

type PinStringKey = "app" | "branch" | "commit" | "selector" | "text" | "body";

function toPinPayload(input: ReviewPinInput): ReviewPinCreate {
  const out: ReviewPinCreate = { intent: input.intent, note: input.note };
  const textKeys: readonly PinStringKey[] = ["app", "branch", "commit", "selector", "text", "body"];
  for (const k of textKeys) {
    const v = input[k];
    if (v) out[k] = v;
  }
  if (input.status) out.status = input.status;
  if (input.copyId !== undefined) out.copyId = input.copyId;
  if (input.svelteLoc !== undefined) out.svelteLoc = input.svelteLoc;
  const rawImages = input.images && input.images.length > 0 ? input.images : input.image ? [input.image] : [];
  const cloned = rawImages.map(cloneReviewImage).filter((img): img is ReviewPinImage => img !== undefined);
  if (cloned.length > 0) out.images = cloned;
  return out;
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
    async load() {
      const res = await window.sidebar.reviewLoad();
      return {
        pins: res.pins,
        copy: res.copy,
        ...(res.branch ? { branch: res.branch } : {}),
        ...(res.commit ? { commit: res.commit } : {}),
        ...(res.dirty ? { dirty: true } : {}),
        ...(res.label ? { label: res.label } : {}),
      };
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
