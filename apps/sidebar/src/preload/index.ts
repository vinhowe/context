// The renderer's window onto main: `window.sidebar` (typed by $shared/ipc) and `window.desktopBridge`
// (the T3 desktop bridge subset consumed by `@context/agents`).
import { contextBridge, ipcRenderer, sharedTexture, webFrame } from "electron";
import { injectBrowserAction } from "electron-chrome-extensions/browser-action";
import {
  BROWSER_PUSHES,
  BROWSER_REQUESTS,
  browserInvokeMethod,
  browserListenMethod,
  type BrowserPreloadApi,
  type BrowserPushes,
  type BrowserRequests,
} from "../shared/browser-ipc";
import { CORE_IPC_SPEC, DESKTOP_BRIDGE_INVOKE, type CanvasLiveFrameUvRect, type CorePreloadApi } from "../shared/ipc";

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

function ipcListen<T>(channel: string, cb: (payload: T) => void): () => void {
  // Always discard `cb`'s return value: returning a Svelte `$state` proxy from a shorthand
  // arrow callback across Electron's contextBridge throws `An object could not be cloned`.
  const handler = (_e: Electron.IpcRendererEvent, payload: T) => {
    cb(payload);
  };
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

function bindEntries(
  out: Record<string, unknown>,
  entries: Record<string, string>,
  make: (ch: string) => unknown,
): void {
  for (const [name, ch] of Object.entries(entries)) out[name] = make(ch);
}

function buildCoreBridge(): CorePreloadApi {
  const out: Record<string, unknown> = {};
  bindEntries(
    out,
    CORE_IPC_SPEC.invoke,
    (ch) =>
      (...args: unknown[]) =>
        ipcRenderer.invoke(ch, ...args),
  );
  bindEntries(
    out,
    CORE_IPC_SPEC.send,
    (ch) =>
      (...args: unknown[]) =>
        ipcRenderer.send(ch, ...args),
  );
  bindEntries(out, CORE_IPC_SPEC.on, (ch) => (cb: (payload: unknown) => void) => {
    ipcRenderer.on(ch, (_e, payload: unknown) => {
      cb(payload);
    });
  });
  bindEntries(out, CORE_IPC_SPEC.listen, (ch) => (cb: (payload: unknown) => void) => ipcListen(ch, cb));
  return out as unknown as CorePreloadApi;
}

function buildBrowserPreloadApi(): BrowserPreloadApi {
  const out: Record<string, unknown> = {
    setLayout: (...args: unknown[]) => ipcRenderer.send("browser:layout", ...args),
  };
  for (const ch of Object.keys(BROWSER_REQUESTS) as (keyof BrowserRequests)[]) {
    out[browserInvokeMethod(ch)] = (...args: unknown[]) => ipcRenderer.invoke(ch, ...args);
  }
  for (const ch of Object.keys(BROWSER_PUSHES) as (keyof BrowserPushes)[]) {
    out[browserListenMethod(ch)] = (cb: (payload: unknown) => void) => ipcListen(ch, cb);
  }
  return out as unknown as BrowserPreloadApi;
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

if (location.hash === "#context" || location.hash === "#overlay") {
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
  ...buildCoreBridge(),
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

contextBridge.exposeInMainWorld("desktopBridge", {
  getLocalEnvironmentBootstraps: (): readonly unknown[] =>
    ipcRenderer.sendSync("agents-bridge:local-bootstraps") as readonly unknown[],
  ...Object.fromEntries(
    Object.entries(DESKTOP_BRIDGE_INVOKE).map(([k, ch]) => [
      k,
      (...args: unknown[]) => ipcRenderer.invoke(ch, ...args),
    ]),
  ),
  onSshPasswordPrompt: (listener: (request: unknown) => void) => ipcListen("agents-bridge:ssh-prompt", listener),
  onSshPasswordPromptSettled: (listener: (requestId: string) => void) =>
    ipcListen("agents-bridge:ssh-prompt-settled", listener),
});

export type SidebarApi = typeof api;
