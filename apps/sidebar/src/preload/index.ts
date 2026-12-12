// The renderer's window onto main: `window.sidebar` (typed by $shared/ipc) and `window.desktopBridge`
// (the T3 desktop bridge subset consumed by `@context/agents`).
import { contextBridge, ipcRenderer, sharedTexture, webFrame } from "electron";
import { injectBrowserAction } from "electron-chrome-extensions/browser-action";
import type { CanvasLiveFrameUvRect, Commands, Pushes, Requests } from "../shared/ipc";
import { buildBrowserPreloadApi, buildPreloadBridge, ipcListen } from "./browser";

const SHARED_FRAME_MSG_TYPE = "__context_canvas_shared_frame__";
let sharedFrameListenerCount = 0;

function parseUvRect(raw: unknown): CanvasLiveFrameUvRect | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const nums = [r.u0, r.v0, r.u1, r.v1];
  if (!nums.every((v): v is number => typeof v === "number" && Number.isFinite(v))) return undefined;
  const [u0, v0, u1, v1] = nums as [number, number, number, number];
  return { u0, v0, u1, v1 };
}

if (typeof sharedTexture.setSharedTextureReceiver === "function") {
  sharedTexture.setSharedTextureReceiver(({ importedSharedTexture }, meta: unknown) => {
    try {
      const m = meta as { frameId?: unknown; seq?: unknown; uvRect?: unknown } | undefined;
      if (sharedFrameListenerCount <= 0 || typeof m?.frameId !== "string" || typeof m.seq !== "number") {
        return Promise.resolve();
      }
      const uvRect = parseUvRect(m.uvRect);
      const videoFrame = importedSharedTexture.getVideoFrame();
      window.postMessage(
        { type: SHARED_FRAME_MSG_TYPE, frameId: m.frameId, seq: m.seq, ...(uvRect ? { uvRect } : {}), videoFrame },
        "*",
        [videoFrame],
      );
    } catch {
      // Drop transient frame import errors cleanly; `finally` releases the shared handle.
    } finally {
      importedSharedTexture.release();
    }
    return Promise.resolve();
  });
}

if (location.hash === "#context") {
  injectBrowserAction();
}
if ((location.hash === "#context" || location.hash === "#tasks") && process.platform === "darwin") {
  const syncInset = () => {
    document.documentElement.style.setProperty(
      "--desktop-window-controls-inset",
      `${String(78 / webFrame.getZoomFactor())}px`,
    );
  };
  window.addEventListener("DOMContentLoaded", syncInset, { once: true });
  window.addEventListener("resize", syncInset);
}

const api = {
  ...buildPreloadBridge<Requests, Commands, Pushes>()({
    invoke: {
      storeOptions: "store:options",
      linkTitle: "link:title",
      linkIcon: "link:icon",
      capture: "capture:region",
      storeAsset: "asset:store",
      setLayout: "wm:set",
      status: "wm:status",
      debug: "wm:debug",
      reviewLoad: "review:load",
      reviewCreate: "review:create",
      reviewDismiss: "review:dismiss",
      reviewCopy: "review:copy",
      reviewCapture: "review:capture",
      reviewBuildInfo: "review:build-info",
      pendingUpdate: "update:pending",
      buildInfo: "update:build-info",
      canvasFramesSnapshot: "canvas-frame:snapshot",
      canvasFramesInspect: "canvas-frame:inspect",
      statsGet: "stats:get",
      statsRefresh: "stats:refresh",
      statsSetConfig: "stats:set-config",
      taskManagerGet: "task-manager:get",
      taskManagerRefresh: "task-manager:refresh",
      taskManagerAction: "task-manager:action",
    },
    send: {
      remindUp: "remind:up",
      yieldFocus: "win:yield",
      takeKeyboard: "win:take-keyboard",
      writingTab: "write:tab",
      writingTabClosed: "write:tab-closed",
      openWriting: "write:open",
      openContext: "context:open",
      contextNotify: "context:notify",
      contextNotifyDismiss: "context:notify-dismiss",
      contextReady: "context:ready",
      popOut: "win:pop-out",
      inPrivate: "attention:private",
      reportFocus: "win:dom-focus",
      setColumns: "win:columns",
      summonDrawn: "win:summon-drawn",
      report: "diag:report",
      reportStall: "diag:stall",
      openExternal: "open:external",
      openAsset: "open:asset",
      copy: "clipboard:write",
      recordUsage: "usage:record",
      restartToUpdate: "update:restart",
      canvasFramesSync: "canvas-frame:sync",
      canvasFramesInput: "canvas-frame:input",
      canvasFramesReload: "canvas-frame:reload",
      canvasFramesDispose: "canvas-frame:dispose",
      openTaskManager: "task-manager:open",
      statsSetUsageLimits: "stats:usage-limits",
    },
    on: {
      onRemindSaid: "remind:said",
      onCaptured: "capture:done",
      onYielding: "win:yielding",
      onSummon: "win:summon",
      onWritingOpen: "write:open",
      onWritingTabs: "write:tabs",
      onWritingCloseTab: "write:close-tab",
      onWarm: "win:warm",
      onContextNavigate: "context:navigate",
      onInset: "win:inset",
      onCycle: "win:cycle",
      onStatus: "wm:changed",
      onUpdateChanged: "update:changed",
      onStatsSnapshot: "stats:snapshot",
      onStatsRefreshUsageLimits: "stats:refresh-usage-limits",
      onTaskManagerSnapshot: "task-manager:snapshot",
    },
    listen: { onCanvasFrameStatus: "canvas-frame:status" },
  }),
  blinkMemory: (): { allocated: number; total: number } | null => {
    try {
      const info = process.getBlinkMemoryInfo();
      return { allocated: info.allocated, total: info.total };
    } catch {
      return null;
    }
  },
  onCanvasFrameVideo: (
    cb: (frame: { frameId: string; videoFrame: VideoFrame; seq: number; uvRect?: CanvasLiveFrameUvRect }) => void,
  ): (() => void) => {
    sharedFrameListenerCount += 1;
    const handler = (ev: MessageEvent<unknown>) => {
      if (ev.source !== window || !ev.data || typeof ev.data !== "object") return;
      const d = ev.data as { type?: unknown; frameId?: unknown; seq?: unknown; uvRect?: unknown; videoFrame?: unknown };
      if (d.type !== SHARED_FRAME_MSG_TYPE || typeof d.frameId !== "string" || typeof d.seq !== "number") return;
      if (d.videoFrame instanceof VideoFrame) {
        const uvRect = parseUvRect(d.uvRect);
        cb({ frameId: d.frameId, videoFrame: d.videoFrame, seq: d.seq, ...(uvRect ? { uvRect } : {}) });
      }
    };
    window.addEventListener("message", handler);
    return () => {
      sharedFrameListenerCount = Math.max(0, sharedFrameListenerCount - 1);
      window.removeEventListener("message", handler);
    };
  },
  browser: buildBrowserPreloadApi(),
};

contextBridge.exposeInMainWorld("sidebar", api);

const DESKTOP_INVOKE = {
  getLocalEnvironmentBearerToken: "agents-bridge:local-token",
  getConnectionCatalog: "agents-bridge:catalog-get",
  setConnectionCatalog: "agents-bridge:catalog-set",
  discoverSshHosts: "agents-bridge:ssh-discover",
  resolveSshHost: "agents-bridge:ssh-resolve",
  ensureSshEnvironment: "agents-bridge:ssh-ensure",
  disconnectSshEnvironment: "agents-bridge:ssh-disconnect",
  fetchSshEnvironmentDescriptor: "agents-bridge:ssh-descriptor",
  bootstrapSshBearerSession: "agents-bridge:ssh-bootstrap",
  fetchSshSessionState: "agents-bridge:ssh-session",
  resolveSshPasswordPrompt: "agents-bridge:ssh-prompt-resolve",
} as const;

contextBridge.exposeInMainWorld("desktopBridge", {
  getLocalEnvironmentBootstraps: (): readonly unknown[] =>
    ipcRenderer.sendSync("agents-bridge:local-bootstraps") as readonly unknown[],
  ...Object.fromEntries(
    Object.entries(DESKTOP_INVOKE).map(([k, ch]) => [k, (...args: unknown[]) => ipcRenderer.invoke(ch, ...args)]),
  ),
  onSshPasswordPrompt: (listener: (request: unknown) => void) => ipcListen("agents-bridge:ssh-prompt", listener),
  onSshPasswordPromptSettled: (listener: (requestId: string) => void) =>
    ipcListen("agents-bridge:ssh-prompt-settled", listener),
});

export type SidebarApi = typeof api;
