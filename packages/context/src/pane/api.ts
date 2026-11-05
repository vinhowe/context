// The sidebar's window onto main (`window.sidebar`, preload/index.ts), stood in for in a Chrome side
// panel, where there's no main: the log from the hub (all of it at first, it's small, then what's
// new every few seconds) and what you write back to it; links in a tab, their icons and titles from
// the hub's previews (preview.ts), pictures pasted kept there (assets.ts); what's the Mac's alone (the
// pedals, the screen, the window) quietly nothing. What you write is entries, stances, filings and
// pins: a visit or a task said from a pane isn't (the desktop sidebar follows visits, and would be
// pulled to the pane's thread; time on X is counted by looks anyway).
import type { SidebarApi } from "../../../../apps/sidebar/src/preload/index";
import type { Draft, Ev, EventType } from "$shared/events";
import { newId } from "$shared/ids";
import type { Pushes, SidebarStatus, SyncStatus } from "$shared/ipc";
import { storeAsset } from "./assets";
import { previewOf } from "./preview";

const HUB = "http://neutron:9330";
const EVERY_MS = 3000;
/** Facts a pane doesn't write: where you are, and tasks (see above). */
const NOT_HERE = new Set<EventType>(["focus", "unfocus", "track", "task", "back", "leave", "drop"]);

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const listeners: Partial<Record<string, ((payload: unknown) => void)[]>> = {};
const on =
  <K extends keyof Pushes>(channel: K) =>
  (cb: (payload: Pushes[K]) => void): void => {
    (listeners[channel] ??= []).push(cb as (payload: unknown) => void);
  };
function emit<K extends keyof Pushes>(channel: K, payload: Pushes[K]): void {
  for (const cb of listeners[channel] ?? []) cb(payload);
}

let seq = 0;
let sync: SyncStatus = { state: "connecting", pending: 0 };
const setSync = (state: SyncStatus["state"]): void => {
  if (sync.state === state) return;
  sync = { state, pending: 0 };
  emit("sync:changed", sync);
};

/** Which log the hub keeps (its name): a new one (the log rewritten) means starting over. */
let hub: string | undefined;

/** What's on the hub past `seq`. A hub with a new log: the pane loads again, from the start. */
async function pull(): Promise<Ev[]> {
  const v: unknown = await (await fetch(`${HUB}/events?after=${String(seq)}`)).json();
  if (!isRecord(v) || !Array.isArray(v.events) || typeof v.seq !== "number") throw new Error("not the hub's answer");
  if (typeof v.hub === "string") {
    if (hub !== undefined && v.hub !== hub) location.reload();
    hub = v.hub;
  }
  seq = v.seq;
  return (v.events as unknown[]).filter(
    (e): e is Ev => isRecord(e) && typeof e.id === "string" && typeof e.type === "string",
  );
}

/** What's new, every few seconds, told as it comes. */
function follow(): void {
  setTimeout(() => {
    pull()
      .then((evs) => {
        setSync("online");
        if (evs.length) emit("store:events", evs);
      })
      .catch(() => setSync("offline"))
      .finally(follow);
  }, EVERY_MS);
}

async function load(): Promise<Ev[]> {
  try {
    const evs = await pull();
    setSync("online");
    return evs;
  } finally {
    follow();
  }
}

/** Stamped as yours from this panel, sent, and told here at once (each draft has an id, even one not written). */
async function append(drafts: Draft[]): Promise<string[]> {
  const at = new Date().toISOString();
  const evs = drafts.map((d): Ev => ({ id: newId(), v: 1, at, actor: "you", device: "chrome-panel", ...d }));
  const sent = evs.filter((e) => !NOT_HERE.has(e.type));
  if (sent.length) {
    const res = await fetch(`${HUB}/events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ events: sent }),
    });
    if (!res.ok) throw new Error(`the hub said ${String(res.status)}`);
    emit("store:events", sent);
  }
  return evs.map((e) => e.id);
}

const nothing = (): void => undefined;
const status: SidebarStatus = { pinned: true, side: "right", native: false, trusted: false };

export const panelApi: SidebarApi = {
  load,
  append,
  onEvents: on("store:events"),
  syncStatus: () => Promise.resolve(sync),
  onSync: on("sync:changed"),
  useServer: () => Promise.resolve("there" as const), // (the panel's hub is the real one, always)
  topWindows: (tasks) => Promise.resolve(tasks.map(() => ({ windows: [], ms: 0 }))),
  linkTitle: async (url) => (await previewOf(url)).title ?? null,
  linkIcon: async (url) => (await previewOf(url)).icon ?? null,
  capture: () => Promise.resolve({ cancelled: true }),
  storeAsset, // (on the hub: assets.ts)
  onCaptured: on("capture:done"),
  yieldFocus: nothing,
  takeKeyboard: nothing,
  onYielding: on("win:yielding"),
  onSummon: on("win:summon"),
  onWritingOpen: on("write:open"),
  onWritingTabs: on("write:tabs"),
  onWritingCloseTab: on("write:close-tab"),
  writingTab: nothing,
  writingTabClosed: nothing,
  onWarm: on("win:warm"),
  onPedal: on("pedal"),
  onBoxAnswer: on("box:answer"),
  openBox: nothing,
  showTask: nothing,
  openWriting: nothing,
  inPrivate: nothing,
  onInset: on("win:inset"),
  reportFocus: nothing,
  summonDrawn: nothing,
  // (The cohere cards are the desktop app's windows of their own.)
  cohereOpen: nothing,
  cohereClose: nothing,
  onCohereOpen: on("cohere:open"),
  onCycle: on("win:cycle"),
  setLayout: () => Promise.resolve(status),
  status: () => Promise.resolve(status),
  onStatus: on("wm:changed"),
  debug: () => Promise.resolve({ status: { ok: true } }),
  report: nothing,
  openExternal: (url) => void chrome.tabs.create({ url }),
  openAsset: (name) => void chrome.tabs.create({ url: `${HUB}/assets/${encodeURIComponent(name)}` }),
  copy: (text) => void navigator.clipboard.writeText(text),
  recordUsage: nothing,
};
