// Host bridges connecting the Context window shell to Canvas live frames, hub HTTP URLs, and outliner links.
import type { CanvasHostConfig, LiveAppFrameBridge } from "@context/canvas-web/host";
import type { BuildInfo } from "$shared/ipc";
import type { Id } from "$shared/model";
import type { CanvasPaletteBridge } from "../canvas-palette-provider";

export function mergePendingUpdate(
  prev: BuildInfo | null,
  pending: {
    readonly commit?: string;
    readonly sha: string;
    readonly subject?: string;
    readonly builtAt?: string;
  } | null,
): BuildInfo {
  return {
    runningSha: prev?.runningSha ?? null,
    stagedSha: pending ? (pending.commit ?? pending.sha) : null,
    ...(pending ? { subject: pending.subject, builtAt: pending.builtAt } : {}),
  };
}

export function httpBaseFromHub(hub: string | null): string {
  return hub
    ? hub
        .replace(/^ws/i, "http")
        .replace(/\/sync\/?$/i, "")
        .replace(/\/+$/, "")
    : "http://127.0.0.1:9330";
}

export function createLiveFramesBridge(): LiveAppFrameBridge {
  return {
    syncFrames: (specs) => window.sidebar.canvasFramesSync([...specs]),
    onFrameVideo: (cb) => window.sidebar.onCanvasFrameVideo(cb),
    onFrameStatus: (cb) => window.sidebar.onCanvasFrameStatus(cb),
    sendInput: (frameId, event) => window.sidebar.canvasFramesInput(frameId, event),
    reload: (frameId) => window.sidebar.canvasFramesReload(frameId),
    captureSnapshot: (frameId) => window.sidebar.canvasFramesSnapshot(frameId),
    inspectDesign: (frameId) => window.sidebar.canvasFramesInspect(frameId),
    disposeAll: () => window.sidebar.canvasFramesDispose(),
  };
}

export function createCanvasHostConfig(opts: {
  readonly canvasServer: string | null;
  readonly boardId?: string;
  readonly liveFrames: LiveAppFrameBridge;
  readonly paletteHost: CanvasPaletteBridge["host"];
}): CanvasHostConfig {
  return {
    apiBaseUrl: "/canvas-proxy",
    ...(opts.canvasServer ? { wsBaseUrl: opts.canvasServer.replace(/^http/i, "ws") } : {}),
    fontsBaseUrl: "/assets/fonts",
    fallbackFontsBaseUrl: "/assets/fallback-fonts",
    syncUrl: false,
    ...(opts.boardId ? { initialBoardId: opts.boardId } : {}),
    embedded: true,
    liveFrames: opts.liveFrames,
    paletteHost: opts.paletteHost,
  };
}

export function linkEntryToAgentThread(entryId: Id, environmentId: string, threadId: string): void {
  void Promise.all([import("../store.svelte"), import("../actions")])
    .then(async ([{ store }, { linkAgent }]) => {
      await store.init();
      await linkAgent(entryId, { environmentId, threadId });
    })
    .catch(() => undefined);
}
