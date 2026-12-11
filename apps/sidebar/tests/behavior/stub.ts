// A stand-in for the preload's window.sidebar, for driving the renderer in a plain browser.
// Each function here is installed into the page by its source text (Playwright's
// addInitScript), in the order of STUB, so none may use anything from outside itself; they
// share state through window.__test. Every call structured-clones its arguments, like real
// IPC (so a Svelte proxy that would break on the Mac throws here too).
import type { SidebarApi } from "../../src/preload/index";
import type { Ev, EventData, EventType } from "../../src/shared/events";
import type { Pushes, SidebarStatus, StoreOptions } from "../../src/shared/ipc";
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
  coreApi?: Partial<SidebarApi>;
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
    log.push({ id: `S${String(log.length).padStart(3, "0")}`, type, at, actor: "you", device: "seed", data } as Ev);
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

function installCoreApi(): void {
  const test = window.__test;
  const options: StoreOptions = { device: "test", store: "test", hub: "ws://hub.test/sync", storage: "memory" };
  const pushMap: Record<string, keyof Pushes> = {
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
  };
  const recorded = [
    "inPrivate",
    "writingTab",
    "writingTabClosed",
    "openWriting",
    "setColumns",
    "report",
    "openExternal",
    "openAsset",
    "openContext",
    "popOut",
    "copy",
  ];
  test.coreApi = {
    ...Object.fromEntries(Object.entries(pushMap).map(([k, ch]) => [k, test.on(ch)])),
    ...Object.fromEntries(recorded.map((n) => [n, (arg: unknown) => test.record(n, arg)])),
    storeOptions: () => Promise.resolve(options),
    capture: (caption) => {
      test.record("capture", { caption });
      const digit = test.picture;
      test.picture = undefined;
      if (!digit) return Promise.resolve({ cancelled: true as const });
      return Promise.resolve({ attachment: { kind: "image" as const, sha: digit.repeat(64), ext: "png" } });
    },
    linkTitle: (url) => Promise.resolve(url === "https://example.com/an-article" ? "An [article], fetched" : null),
    storeAsset: (bytes, ext) => {
      test.record("storeAsset", { bytes: bytes.length, ext });
      let h = 2166136261;
      for (const b of bytes) h = Math.imul(h ^ b, 16777619) >>> 0;
      return Promise.resolve(`${h.toString(16).padStart(8, "0").repeat(8)}.${ext}`);
    },
    reviewLoad: () => Promise.resolve({ pins: [], copy: {} }),
    reviewDismiss: () => Promise.resolve(true),
    buildInfo: () => Promise.resolve({ runningSha: null, stagedSha: null }),
  };
}

function installStatsApi(): void {
  const test = window.__test;
  const empty = {
    disks: [],
    memories: [],
    availableHosts: [],
    slocs: [],
    config: {
      defaultWarn: { unit: "pct" as const, value: 85 },
      overrides: {},
      targets: [],
      repos: [],
      memoryHosts: [],
    },
    polling: false,
  };
  const emptyTm = {
    at: 0,
    totalFootprintKb: 0,
    totalWorkingSetKb: 0,
    totalCpuPct: 0,
    processCount: 0,
    leakSuspectCount: 0,
    footprintSource: "working_set" as const,
    deepMetricsEnabled: true,
    orphanedCrashpadCount: 0,
    activeSamplingPid: null,
    samplingStartedAt: null,
    lastAllocReport: null,
    processes: [],
  };
  test.coreApi = {
    ...test.coreApi,
    statsGet: () => Promise.resolve(empty),
    statsRefresh: () => Promise.resolve(empty),
    statsSetConfig: (config) => Promise.resolve({ ...empty, config: structuredClone(config) }),
    onStatsSnapshot: test.on("stats:snapshot"),
    taskManagerGet: () => Promise.resolve(emptyTm),
    taskManagerRefresh: () => Promise.resolve(emptyTm),
    taskManagerAction: () => Promise.resolve({ ok: true }),
    openTaskManager: () => undefined,
    onTaskManagerSnapshot: test.on("task-manager:snapshot"),
    blinkMemory: () => null,
  };
}

function installBrowserApi(): void {
  const empty = {
    tabs: [],
    activeTabUid: null,
    canReopenClosed: false,
    downloads: [],
    extensions: [],
    extensionLogs: [],
    versions: { electron: "", chrome: "" },
    partition: "persist:browser",
    isDefaultBrowser: false,
  };
  const overrides: Partial<SidebarApi["browser"]> = {
    getState: () => Promise.resolve(empty),
    newTab: () => Promise.resolve(null),
    reopenTab: () => Promise.resolve(null),
    duplicateTab: () => Promise.resolve(null),
    selectionText: () => Promise.resolve(""),
    savePage: () => Promise.resolve({ ok: true }),
    savePdf: () => Promise.resolve({ ok: true }),
    copyUrl: () => Promise.resolve(true),
    getOverlayState: () => Promise.resolve({ kind: "none" }),
    setLayout: () => undefined,
    setDefaultBrowser: () => Promise.resolve({ ok: true, isDefault: true }),
    searchHistory: () => Promise.resolve([]),
    listHistory: () => Promise.resolve([]),
    openNavOffset: () => Promise.resolve(null),
    suggestSearch: () => Promise.resolve([]),
    chromeProfiles: () => Promise.resolve([]),
    chromePreview: () => Promise.resolve(null),
    chromeImport: () =>
      Promise.resolve({
        ok: true,
        cookies: { imported: 0, skipped: 0, failed: 0 },
        extensions: { imported: 0, skipped: 0, failed: 0, storageCopied: 0, errors: [] },
        bookmarks: { imported: 0, skipped: 0 },
        history: { imported: 0 },
        permissions: { imported: 0, skipped: 0 },
      }),
  };
  window.__test.browserApi = new Proxy(overrides, {
    get(target, prop): unknown {
      if (typeof prop !== "string") return undefined;
      if (prop in target) return Reflect.get(target, prop);
      if (prop.startsWith("on")) return () => () => undefined;
      if (prop.startsWith("ext") && prop !== "extClearLogs") return () => Promise.resolve({ ok: false, error: "stub" });
      return () => Promise.resolve(undefined);
    },
  }) as unknown as SidebarApi["browser"];
}

function installWindowApi(): void {
  const test = window.__test;
  let status: SidebarStatus = { pinned: true, side: "right", native: true, trusted: true };
  if (!test.coreApi || !test.browserApi) throw new Error("install*Api helpers must run before installWindowApi");
  const overrides: Partial<SidebarApi> = {
    ...test.coreApi,
    browser: test.browserApi,
    takeKeyboard: () => test.record("takeKeyboard", null),
    yieldFocus: () => test.record("yield", null),
    restartToUpdate: () => test.record("restartToUpdate", null),
    remindUp: (ups) => {
      if (ups.length) test.record("remindUp", ups);
    },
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
    debug: () => Promise.resolve({ status: { ok: true } }),
    recordUsage: (counts) => {
      for (const c of structuredClone(counts)) test.usage.push(c.f);
    },
  };
  const nullAsync = new Set([
    "linkIcon",
    "reviewCreate",
    "reviewCopy",
    "reviewCapture",
    "reviewBuildInfo",
    "pendingUpdate",
    "canvasFramesSnapshot",
    "canvasFramesInspect",
  ]);
  window.sidebar = new Proxy(overrides, {
    get(target, prop): unknown {
      if (typeof prop !== "string") return undefined;
      if (prop in target) return Reflect.get(target, prop);
      if (prop.startsWith("on")) return () => () => undefined;
      return (...args: unknown[]) => {
        for (const a of args) structuredClone(a);
        return nullAsync.has(prop) ? Promise.resolve(null) : undefined;
      };
    },
  }) as unknown as SidebarApi;
}

/** Installed in this order. */
export const STUB = [
  installHooks,
  seedLog,
  installHub,
  installSocket,
  installCoreApi,
  installStatsApi,
  installBrowserApi,
  installWindowApi,
];
