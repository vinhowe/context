// A stand-in for the preload's window.sidebar, for driving the renderer in a plain browser.
// Each function here is installed into the page by its source text (Playwright's
// addInitScript), in the order of STUB, so none may use anything from outside itself; they
// share state through window.__test. The API is typed as the real one, so a contract change the
// stub doesn't follow fails the type check. Every call structured-clones its arguments, like real
// IPC (so a Svelte proxy that would break on the Mac throws here too).
import type { SidebarApi } from "../../src/preload/index";
import type { Draft, Ev, EventData, EventType } from "../../src/shared/events";
import type { Pushes, SidebarStatus } from "../../src/shared/ipc";

interface TestHooks {
  log: Ev[];
  /** Every call into main, as "name <args as JSON>". */
  calls: string[];
  /** The features usage counts said were used (not calls: nothing the user sees). */
  usage: string[];
  /** Push from "main". */
  emit: (channel: keyof Pushes, payload: unknown) => void;
  on: <K extends keyof Pushes>(channel: K) => (cb: (payload: Pushes[K]) => void) => void;
  record: (name: string, args: unknown) => void;
  newId: () => string;
  /** What the page fetches or keeps through main (installContentApi). */
  contentApi?: Pick<SidebarApi, "linkTitle" | "linkIcon" | "storeAsset">;
  /** The half of the API that deals with the log and sync (installStoreApi). */
  storeApi?: Pick<SidebarApi, "load" | "append" | "onEvents" | "syncStatus" | "onSync" | "capture" | "onCaptured">;
  taskApi?: Pick<
    SidebarApi,
    | "topWindows"
    | "onPedal"
    | "onBoxAnswer"
    | "openBox"
    | "inPrivate"
    | "showTask"
    | "onWritingOpen"
    | "onWritingTabs"
    | "onWritingCloseTab"
    | "writingTab"
    | "writingTabClosed"
    | "openWriting"
  >;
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
      v: 1,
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
  seed("file", { entry: "e1", thread: "blog", stance: 4 }, 3000);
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
  seed("file", { entry: "e8", thread: "blog", stance: 5 }, 200);
  seed("file", { entry: "e8", thread: "jobs", stance: 2 }, 200);
  seed("file", { entry: "jobs", thread: "blog" }, 190);
  seed(
    "create",
    { entry: "e9", text: "screenshot", attachments: [{ kind: "image", sha: "a".repeat(64), ext: "png" }] },
    150,
  );
  seed("file", { entry: "e9", thread: "blog" }, 150);
  seed("focus", { thread: "groc" }, 120);
  seed("focus", { thread: "blog" }, 60);
  seed("focus", { thread: "jobs" }, 30);
  seed("focus", { thread: "blog" }, 10);
  seed("edit", { entry: "blog", text: "Blog outline\n\nNotes about **the blog**" }, 9);
}

function installStoreApi(): void {
  const test = window.__test;
  const append = (drafts: Draft[]) =>
    new Promise<string[]>((resolve) => {
      test.record("append", drafts);
      const now = new Date().toISOString();
      const evs = structuredClone(drafts).map((d): Ev => ({
        id: test.newId(),
        v: 1,
        at: now,
        actor: "you",
        device: "test",
        ...d,
      }));
      test.log.push(...evs);
      setTimeout(() => {
        test.emit("store:events", evs);
        setTimeout(() => {
          resolve(evs.map((e) => e.id));
        }, 0);
      }, 0);
    });
  test.storeApi = {
    load: () => Promise.resolve(structuredClone(test.log)),
    append,
    onEvents: test.on("store:events"),
    syncStatus: () => Promise.resolve({ state: "online", pending: 0 }),
    onSync: test.on("sync:changed"),
    capture: (request) => {
      test.record("capture", request);
      return Promise.resolve({ cancelled: true });
    },
    onCaptured: test.on("capture:done"),
  };
}

/** The pedals, the tasks around the screen, and what's kept of the screen. */
function installTaskApi(): void {
  const test = window.__test;
  test.taskApi = {
    // The window history: nothing recorded.
    topWindows: (tasks) => Promise.resolve(tasks.map(() => ({ windows: [], ms: 0 }))),
    onPedal: test.on("pedal"),
    onBoxAnswer: test.on("box:answer"),
    openBox: (show) => {
      test.record("openBox", show);
    },
    inPrivate: (on) => {
      test.record("inPrivate", on);
    },
    showTask: (task) => {
      test.record("showTask", task);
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

function installWindowApi(): void {
  const test = window.__test;
  let status: SidebarStatus = { pinned: true, side: "right", native: true, trusted: true };
  const tell = (name: string) => (args: unknown) => {
    test.record(name, args);
  };
  if (!test.storeApi || !test.taskApi || !test.contentApi)
    throw new Error("installStoreApi, installTaskApi and installContentApi run first");
  const api: SidebarApi = {
    ...test.storeApi,
    ...test.taskApi,
    ...test.contentApi,
    // A test's own data: :dev and :prod don't apply (recorded, so a step can see they were asked).
    useServer: (server) => {
      test.record("server", server);
      return Promise.resolve("test" as const);
    },
    takeKeyboard: () => {
      test.record("takeKeyboard", null);
    },
    yieldFocus: () => {
      test.record("yield", null);
    },
    onYielding: test.on("win:yielding"),
    onSummon: test.on("win:summon"),

    // (The cohere cards are windows of their own: never this page's.)
    cohereOpen: () => {
      test.record("cohereOpen", null);
    },
    cohereClose: () => undefined,
    onCohereOpen: test.on("cohere:open"),
    onWarm: test.on("win:warm"),
    onInset: test.on("win:inset"),
    reportFocus: (focused) => {
      structuredClone(focused);
    },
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
    openExternal: tell("openExternal"),
    openAsset: tell("openAsset"),
    copy: tell("copy"),
    // Usage counts aren't anything the user sees: kept apart from the calls, for the list of
    // features the run never uses.
    recordUsage: (counts) => {
      for (const c of structuredClone(counts)) test.usage.push(c.f);
    },
  };
  window.sidebar = api;
}

/** Installed in this order. */
export const STUB = [installHooks, seedLog, installStoreApi, installTaskApi, installContentApi, installWindowApi];
