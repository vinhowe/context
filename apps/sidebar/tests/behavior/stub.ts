// A stand-in for the preload's window.sidebar, for driving the renderer in a plain browser.
// Each function here is installed into the page by its source text (Playwright's
// addInitScript), in the order of STUB, so none may use anything from outside itself; they
// share state through window.__test. The API is typed as the real one, so a contract change the
// stub doesn't follow fails the type check. Every call structured-clones its arguments, like real
// IPC (so a Svelte proxy that would break on the Mac throws here too).
import type { SidebarApi } from "../../src/preload/index";
import type { Ev, EventData, EventType } from "../../src/shared/events";
import type { Pushes, SidebarStatus, StoreOptions } from "../../src/shared/ipc";
import { installBrowserApi } from "./browser-stub.ts";
import { installHub, installSocket, type HubSide } from "./hub.ts";

interface TestHooks {
  log: Ev[];
  /** Every call into main, as "name <args as JSON>". */
  calls: string[];
  /** The features usage counts said were used (not calls: nothing the user sees). */
  usage: string[];
  /** Push from "main"; "store:events": facts from another device, through the hub. */
  emit: (channel: keyof Pushes | "store:events", payload: unknown) => void;
  /** The hub (installHub): facts from another device, pushed as the phone pushes. */
  fromElsewhere?: (evs: Ev[]) => void;
  hub?: HubSide;
  /** The next capture takes a picture (its sha's one hex digit): else it's cancelled. */
  picture?: string;
  /** The hub unreachable (every connection dropped, and none taken) or back. */
  hubDown?: (down: boolean) => void;
  on: <K extends keyof Pushes>(channel: K) => (cb: (payload: Pushes[K]) => void) => void;
  record: (name: string, args: unknown) => void;
  newId: () => string;
  /** What the page fetches or keeps through main (installContentApi). */
  contentApi?: Pick<SidebarApi, "linkTitle" | "linkIcon" | "storeAsset">;
  /** The dev-review IPC stand-ins (installReviewApi). */
  reviewApi?: Pick<
    SidebarApi,
    | "reviewLoad"
    | "reviewCreate"
    | "reviewDismiss"
    | "reviewCopy"
    | "reviewCapture"
    | "reviewBuildInfo"
    | "pendingUpdate"
    | "buildInfo"
    | "onUpdateChanged"
    | "restartToUpdate"
  >;
  /** Live App Frames IPC stand-ins (installCanvasFramesApi). */
  canvasFramesApi?: Pick<
    SidebarApi,
    | "canvasFramesSync"
    | "canvasFramesInput"
    | "canvasFramesReload"
    | "canvasFramesDispose"
    | "canvasFramesSnapshot"
    | "canvasFramesInspect"
    | "onCanvasFrameStatus"
    | "onCanvasFrameVideo"
  >;
  /** The half of the API that deals with the log and sync (installStoreApi). */
  storeApi?: Pick<SidebarApi, "storeOptions" | "capture" | "onCaptured">;
  taskApi?: Pick<
    SidebarApi,
    | "inPrivate"
    | "onWritingOpen"
    | "onWritingTabs"
    | "onWritingCloseTab"
    | "writingTab"
    | "writingTabClosed"
    | "openWriting"
    | "remindUp"
    | "onRemindSaid"
  >;
  /** Browser & extension-debug IPC stand-ins (installBrowserApi). */
  browserApi?: SidebarApi["browser"];
}

declare global {
  interface Window {
    __test: TestHooks;
  }
}

function installHooks(): void {
  let n = 0;
  const listeners: Partial<Record<string, ((payload: unknown) => void)[]>> = {};
  const calls: string[] = [];
  window.__test = {
    log: [],
    calls,
    usage: [],
    emit: (name, payload) => {
      if (name === "store:events") window.__test.fromElsewhere?.(payload as Ev[]);
      for (const cb of listeners[name] ?? []) cb(payload);
    },
    on: (name) => (cb) => {
      (listeners[name] ??= []).push(cb as (payload: unknown) => void);
    },
    record: (name, args) => {
      calls.push(`${name} ${JSON.stringify(structuredClone(args))}`);
    },
    newId: () => `ID${String(++n).padStart(6, "0")}`,
  };
}

function seedLog(): void {
  const T0 = Date.now();
  const { log } = window.__test;
  const seed = <K extends EventType>(type: K, data: EventData[K], minAgo: number) => {
    const at = new Date(T0 - minAgo * 60000).toISOString();
    log.push({
      id: `S${String(log.length).padStart(3, "0")}`,
      type,

      at,
      actor: "you",
      device: "seed",
      data,
    } as Ev);
  };
  seed("create", { entry: "blog", text: "Blog outline" }, 4000);
  seed("open", { entry: "blog" }, 4000);
  seed("create", { entry: "jobs", text: "Job apps" }, 3990);
  seed("open", { entry: "jobs" }, 3990);
  seed("create", { entry: "groc", text: "Groceries" }, 3980);
  seed("create", { entry: "reci", text: "Recipes" }, 3970);
  seed("file", { entry: "reci", thread: "groc" }, 3970);
  seed("create", { entry: "e1", text: "First thought about the blog" }, 3000);
  seed("file", { entry: "e1", thread: "blog" }, 3000);
  seed("feel", { entry: "e1", stance: 4 }, 3000);
  const long = Array.from({ length: 30 }, (_, i) => `line ${String(i + 1)} of a long entry`).join("\n");
  seed("create", { entry: "e2", text: long }, 1500);
  seed("file", { entry: "e2", thread: "blog" }, 1500);
  seed("create", { entry: "e3", text: "milk" }, 1400);
  seed("file", { entry: "e3", thread: "groc" }, 1400);
  seed("create", { entry: "e4", text: "eggs" }, 1300);
  seed("file", { entry: "e4", thread: "groc" }, 1300);
  seed("create", { entry: "e5", text: "pasta recipe\n\nboil water" }, 1200);
  seed("file", { entry: "e5", thread: "reci" }, 1200);
  seed("create", { entry: "e6", text: "loose note one" }, 2900);
  seed("create", { entry: "e7", text: "loose note two, with a [link](https://example.com)" }, 100);
  seed("create", { entry: "e8", text: "bridge entry" }, 200);
  seed("file", { entry: "e8", thread: "blog" }, 200);
  seed("feel", { entry: "e8", stance: 5 }, 200);
  seed("file", { entry: "e8", thread: "jobs" }, 200);
  seed("feel", { entry: "e8", stance: 2 }, 200);
  seed("file", { entry: "jobs", thread: "blog" }, 190);
  seed(
    "create",
    { entry: "e9", text: "screenshot", attachments: [{ kind: "image", sha: "a".repeat(64), ext: "png" }] },
    150,
  );
  seed("file", { entry: "e9", thread: "blog" }, 150);
  seed("edit", { entry: "blog", text: "Blog outline\n\nNotes about **the blog**" }, 9);
}

function installStoreApi(): void {
  const test = window.__test;
  const options: StoreOptions = {
    device: "test",
    store: "test",
    hub: "ws://hub.test/sync",
    storage: "memory",
  };
  test.storeApi = {
    storeOptions: () => Promise.resolve(options),
    capture: (caption) => {
      test.record("capture", { caption });
      const digit = test.picture;
      test.picture = undefined;
      if (!digit) return Promise.resolve({ cancelled: true as const });
      return Promise.resolve({ attachment: { kind: "image" as const, sha: digit.repeat(64), ext: "png" } });
    },
    onCaptured: test.on("capture:done"),
  };
}

/** Whether the screen may be captured, and the writing window. */
function installTaskApi(): void {
  const test = window.__test;
  test.taskApi = {
    inPrivate: (on) => {
      test.record("inPrivate", on);
    },
    // The writing window (main/writing.ts): not really open here.
    onWritingOpen: test.on("write:open"),
    onWritingTabs: test.on("write:tabs"),
    onWritingCloseTab: test.on("write:close-tab"),
    writingTab: (to) => {
      test.record("writingTab", to);
    },
    writingTabClosed: (entry) => {
      test.record("writingTabClosed", entry);
    },
    openWriting: (entry) => {
      test.record("openWriting", entry);
    },
    // (The reminders due, to show: a step can see them asked.)
    remindUp: (ups) => {
      if (ups.length) test.record("remindUp", ups);
    },
    onRemindSaid: test.on("remind:said"),
  };
}

/** What the page fetches or keeps through main: pages and icons, as if fetched (one page has a
 *  title; nothing has an icon), and a picture pasted, kept as main keeps one, by its content
 *  (recorded: its size and kind; a stand-in for its sha256: the test page has no crypto.subtle). */
function installContentApi(): void {
  const test = window.__test;
  test.contentApi = {
    linkTitle: (url) => Promise.resolve(url === "https://example.com/an-article" ? "An [article], fetched" : null),
    linkIcon: () => Promise.resolve(null),
    storeAsset: (bytes, ext) => {
      test.record("storeAsset", { bytes: bytes.length, ext });
      let h = 2166136261;
      for (const b of bytes) h = Math.imul(h ^ b, 16777619) >>> 0;
      return Promise.resolve(`${h.toString(16).padStart(8, "0").repeat(8)}.${ext}`);
    },
  };
}

function installReviewApi(): void {
  window.__test.reviewApi = {
    reviewLoad: () => Promise.resolve({ pins: [], copy: {} }),
    reviewCreate: () => Promise.resolve(null),
    reviewDismiss: () => Promise.resolve(true),
    reviewCopy: () => Promise.resolve(null),
    reviewCapture: () => Promise.resolve(null),
    reviewBuildInfo: () => Promise.resolve(null),
    pendingUpdate: () => Promise.resolve(null),
    buildInfo: () => Promise.resolve({ runningSha: null, stagedSha: null }),
    onUpdateChanged: window.__test.on("update:changed"),
    restartToUpdate: () => {
      window.__test.record("restartToUpdate", null);
    },
  };
}

function installCanvasFramesApi(): void {
  window.__test.canvasFramesApi = {
    canvasFramesSync: () => undefined,
    canvasFramesInput: () => undefined,
    canvasFramesReload: () => undefined,
    canvasFramesDispose: () => undefined,
    canvasFramesSnapshot: () => Promise.resolve(null),
    canvasFramesInspect: () => Promise.resolve(null),
    onCanvasFrameStatus: () => () => undefined,
    onCanvasFrameVideo: () => () => undefined,
  };
}

function installWindowApi(): void {
  const test = window.__test;
  let status: SidebarStatus = { pinned: true, side: "right", native: true, trusted: true };
  const tell = (name: string) => (args: unknown) => {
    test.record(name, args);
  };
  const { storeApi, taskApi, contentApi, reviewApi, browserApi, canvasFramesApi } = test;
  if (!storeApi || !taskApi || !contentApi || !reviewApi || !browserApi || !canvasFramesApi)
    throw new Error("install*Api helpers must run before installWindowApi");
  const api: SidebarApi = {
    ...storeApi,
    ...taskApi,
    ...contentApi,
    ...reviewApi,
    ...canvasFramesApi,
    browser: browserApi,
    takeKeyboard: () => {
      test.record("takeKeyboard", null);
    },
    yieldFocus: () => {
      test.record("yield", null);
    },
    onYielding: test.on("win:yielding"),
    onSummon: test.on("win:summon"),
    onWarm: test.on("win:warm"),
    onInset: test.on("win:inset"),
    reportFocus: (focused) => {
      structuredClone(focused);
    },
    setColumns: (n) => test.record("setColumns", n),
    summonDrawn: () => undefined,
    onCycle: test.on("win:cycle"),
    setLayout: (change) => {
      test.record("setLayout", change);
      status = {
        ...status,
        ...(change.pinned !== undefined ? { pinned: change.pinned } : {}),
        ...(change.side ? { side: change.side } : {}),
      };
      return Promise.resolve(status);
    },
    status: () => Promise.resolve(status),
    onStatus: test.on("wm:changed"),
    debug: () => Promise.resolve({ status: { ok: true } }),
    report: tell("report"),
    reportStall: () => undefined,
    openExternal: tell("openExternal"),
    openAsset: tell("openAsset"),
    openContext: tell("openContext"),
    contextReady: () => undefined,
    onContextNavigate: test.on("context:navigate"),
    popOut: tell("popOut"),
    copy: tell("copy"),
    recordUsage: (counts) => {
      for (const c of structuredClone(counts)) test.usage.push(c.f);
    },
  };
  window.sidebar = api;
}

/** Installed in this order. */
export const STUB = [
  installHooks,
  seedLog,
  installHub,
  installSocket,
  installStoreApi,
  installTaskApi,
  installContentApi,
  installReviewApi,
  installCanvasFramesApi,
  installBrowserApi,
  installWindowApi,
];
