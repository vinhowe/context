// Renderer-side ReviewTransport bridging @context/dev-review over window.sidebar IPC (plain values only).
import type { ReviewTransport } from "@context/dev-review";

export function createSidebarReviewTransport(): ReviewTransport {
  return {
    async load() {
      const res = await window.sidebar.reviewLoad();
      return { pins: res.pins, copy: res.copy, ...(res.label ? { label: res.label } : {}) };
    },
    createPin(input) {
      return window.sidebar.reviewCreate({
        intent: input.intent,
        note: input.note,
        ...(input.app ? { app: input.app } : {}),
        ...(input.branch ? { branch: input.branch } : {}),
        ...(input.status ? { status: input.status } : {}),
        ...(input.copyId !== undefined ? { copyId: input.copyId } : {}),
        ...(input.svelteLoc !== undefined ? { svelteLoc: input.svelteLoc } : {}),
        ...(input.selector ? { selector: input.selector } : {}),
        ...(input.text ? { text: input.text } : {}),
        ...(input.image
          ? {
              image: {
                bytes: new Uint8Array(input.image.bytes),
                ext: input.image.ext,
                ...(input.image.caption ? { caption: input.image.caption } : {}),
              },
            }
          : {}),
      });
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
    openTracker(issueId) {
      window.sidebar.openAgents({ kind: "issues", ...(issueId ? { issueId } : {}) });
    },
  };
}
