// The renderer's window onto main: `window.sidebar` (typed by $shared/ipc) and `window.desktopBridge`
// (the T3 desktop bridge subset consumed by `@context/agents`).
import { contextBridge, ipcRenderer, sharedTexture, webFrame } from "electron";
import { injectBrowserAction } from "electron-chrome-extensions/browser-action";
import type { CanvasLiveFrameUvRect, Commands, Pushes, Requests } from "../shared/ipc";
import { buildBrowserPreloadApi } from "./browser";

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

if (process.platform === "darwin" && location.hash === "#context") {
  const syncInset = () => {
    document.documentElement.style.setProperty(
      "--desktop-window-controls-inset",
      `${String(78 / webFrame.getZoomFactor())}px`,
    );
  };
  window.addEventListener("DOMContentLoaded", syncInset, { once: true });
  window.addEventListener("resize", syncInset);
}

const invoke = <K extends keyof Requests>(channel: K, ...args: Requests[K]["args"]) =>
  ipcRenderer.invoke(channel, ...args) as Promise<Requests[K]["result"]>;
const tell = <K extends keyof Commands>(channel: K, ...args: Commands[K]) => {
  ipcRenderer.send(channel, ...args);
};
const on =
  <K extends keyof Pushes>(channel: K) =>
  (cb: (payload: Pushes[K]) => void) => {
    ipcRenderer.on(channel, (_e, payload: Pushes[K]) => {
      cb(payload);
    });
  };

const api = {
  storeOptions: () => invoke("store:options"),
  linkTitle: (url: string) => invoke("link:title", url),
  linkIcon: (url: string) => invoke("link:icon", url),

  capture: (caption: boolean) => invoke("capture:region", caption),
  remindUp: (ups: Commands["remind:up"][0]) => tell("remind:up", ups),
  onRemindSaid: on("remind:said"),
  storeAsset: (bytes: Uint8Array, ext: string) => invoke("asset:store", bytes, ext),
  onCaptured: on("capture:done"),

  yieldFocus: () => tell("win:yield"),
  takeKeyboard: () => tell("win:take-keyboard"),
  onYielding: on("win:yielding"),
  onSummon: on("win:summon"),
  onWritingOpen: on("write:open"),
  onWritingTabs: on("write:tabs"),
  onWritingCloseTab: on("write:close-tab"),
  writingTab: (to: Commands["write:tab"][0]) => tell("write:tab", to),
  writingTabClosed: (entry: Commands["write:tab-closed"][0]) => tell("write:tab-closed", entry),
  onWarm: on("win:warm"),
  openWriting: (entry: Commands["write:open"][0]) => tell("write:open", entry),
  openContext: (target: Commands["context:open"][0]) => tell("context:open", target),
  contextReady: () => tell("context:ready"),
  onContextNavigate: on("context:navigate"),
  popOut: (thread: Commands["win:pop-out"][0]) => tell("win:pop-out", thread),
  inPrivate: (on: boolean) => tell("attention:private", on),
  onInset: on("win:inset"),
  reportFocus: (focused: boolean) => tell("win:dom-focus", focused),
  setColumns: (n: number) => tell("win:columns", n),
  summonDrawn: () => tell("win:summon-drawn"),
  onCycle: on("win:cycle"),

  setLayout: (change: Requests["wm:set"]["args"][0]) => invoke("wm:set", change),
  status: () => invoke("wm:status"),
  onStatus: on("wm:changed"),
  debug: () => invoke("wm:debug"),

  reviewLoad: () => invoke("review:load"),
  reviewCreate: (input: Requests["review:create"]["args"][0]) => invoke("review:create", input),
  reviewDismiss: (id: string) => invoke("review:dismiss", id),
  reviewCopy: (update: Requests["review:copy"]["args"][0]) => invoke("review:copy", update),
  reviewCapture: (rect?: Requests["review:capture"]["args"][0]) => invoke("review:capture", rect),
  reviewBuildInfo: (sha: string, app?: string) => invoke("review:build-info", sha, app),

  report: (problem: Commands["diag:report"][0]) => tell("diag:report", problem),
  reportStall: (ms: number, message: string) => tell("diag:stall", ms, message),
  openExternal: (url: string) => tell("open:external", url),
  openAsset: (name: string) => tell("open:asset", name),
  copy: (text: string) => tell("clipboard:write", text),
  recordUsage: (counts: Commands["usage:record"][0]) => tell("usage:record", counts),
  pendingUpdate: () => invoke("update:pending"),
  buildInfo: () => invoke("update:build-info"),
  onUpdateChanged: on("update:changed"),
  restartToUpdate: () => tell("update:restart"),

  canvasFramesSync: (specs: Commands["canvas-frame:sync"][0]) => tell("canvas-frame:sync", specs),
  canvasFramesInput: (frameId: string, event: Commands["canvas-frame:input"][1]) =>
    tell("canvas-frame:input", frameId, event),
  canvasFramesReload: (frameId: string) => tell("canvas-frame:reload", frameId),
  canvasFramesDispose: () => tell("canvas-frame:dispose"),
  canvasFramesSnapshot: (frameId: string) => invoke("canvas-frame:snapshot", frameId),
  canvasFramesInspect: (frameId: string) => invoke("canvas-frame:inspect", frameId),
  onCanvasFrameStatus: (cb: (status: Pushes["canvas-frame:status"]) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, status: Pushes["canvas-frame:status"]) => cb(status);
    ipcRenderer.on("canvas-frame:status", handler);
    return () => ipcRenderer.removeListener("canvas-frame:status", handler);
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

const desktopBridge = {
  getLocalEnvironmentBootstraps: (): readonly unknown[] =>
    ipcRenderer.sendSync("agents-bridge:local-bootstraps") as readonly unknown[],
  getLocalEnvironmentBearerToken: (): Promise<string> => ipcRenderer.invoke("agents-bridge:local-token"),
  getConnectionCatalog: (): Promise<string | null> => ipcRenderer.invoke("agents-bridge:catalog-get"),
  setConnectionCatalog: (catalog: string): Promise<boolean> => ipcRenderer.invoke("agents-bridge:catalog-set", catalog),
  discoverSshHosts: (): Promise<readonly unknown[]> => ipcRenderer.invoke("agents-bridge:ssh-discover"),
  resolveSshHost: (alias: string): Promise<unknown> => ipcRenderer.invoke("agents-bridge:ssh-resolve", alias),
  ensureSshEnvironment: (target: unknown, options?: { issuePairingToken?: boolean }): Promise<unknown> =>
    ipcRenderer.invoke("agents-bridge:ssh-ensure", target, options),
  disconnectSshEnvironment: (target: unknown): Promise<void> =>
    ipcRenderer.invoke("agents-bridge:ssh-disconnect", target),
  fetchSshEnvironmentDescriptor: (httpBaseUrl: string): Promise<unknown> =>
    ipcRenderer.invoke("agents-bridge:ssh-descriptor", httpBaseUrl),
  bootstrapSshBearerSession: (httpBaseUrl: string, credential: string): Promise<unknown> =>
    ipcRenderer.invoke("agents-bridge:ssh-bootstrap", httpBaseUrl, credential),
  fetchSshSessionState: (httpBaseUrl: string, bearerToken: string): Promise<unknown> =>
    ipcRenderer.invoke("agents-bridge:ssh-session", httpBaseUrl, bearerToken),
  onSshPasswordPrompt: (listener: (request: unknown) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, request: unknown) => listener(request);
    ipcRenderer.on("agents-bridge:ssh-prompt", handler);
    return () => ipcRenderer.removeListener("agents-bridge:ssh-prompt", handler);
  },
  onSshPasswordPromptSettled: (listener: (requestId: string) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, requestId: string) => listener(requestId);
    ipcRenderer.on("agents-bridge:ssh-prompt-settled", handler);
    return () => ipcRenderer.removeListener("agents-bridge:ssh-prompt-settled", handler);
  },
  resolveSshPasswordPrompt: (requestId: string, password: string | null): Promise<void> =>
    ipcRenderer.invoke("agents-bridge:ssh-prompt-resolve", requestId, password),
};

contextBridge.exposeInMainWorld("desktopBridge", desktopBridge);

export type SidebarApi = typeof api;
