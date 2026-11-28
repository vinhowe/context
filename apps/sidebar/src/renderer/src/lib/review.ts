// Renderer-side ReviewTransport bridging @context/dev-review over window.sidebar IPC (plain values only).
import type { ReviewPinInput, ReviewTransport } from "@context/dev-review";
import type { ReviewPinCreate } from "$shared/ipc";

function cloneReviewImage(image: ReviewPinInput["image"]): ReviewPinCreate["image"] {
  if (!image) return undefined;
  return {
    bytes: new Uint8Array(image.bytes),
    ext: image.ext,
    ...(image.caption ? { caption: image.caption } : {}),
  };
}

type PinStringKey = "app" | "branch" | "commit" | "selector" | "text";

function toPinPayload(input: ReviewPinInput): ReviewPinCreate {
  const out: ReviewPinCreate = { intent: input.intent, note: input.note };
  const textKeys: readonly PinStringKey[] = ["app", "branch", "commit", "selector", "text"];
  for (const k of textKeys) {
    const v = input[k];
    if (v) out[k] = v;
  }
  if (input.status) out.status = input.status;
  if (input.copyId !== undefined) out.copyId = input.copyId;
  if (input.svelteLoc !== undefined) out.svelteLoc = input.svelteLoc;
  const image = cloneReviewImage(input.image);
  if (image) out.image = image;
  return out;
}

export function createSidebarReviewTransport(): ReviewTransport {
  return {
    async load() {
      const res = await window.sidebar.reviewLoad();
      return {
        pins: res.pins,
        copy: res.copy,
        ...(res.commit ? { commit: res.commit } : {}),
        ...(res.label ? { label: res.label } : {}),
      };
    },
    createPin(input) {
      return window.sidebar.reviewCreate(toPinPayload(input));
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
      window.sidebar.openAgents({ kind: "issues", ...(issueId ? { issueId } : {}) });
    },
  };
}
