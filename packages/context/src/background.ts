// Context's service worker: the looks its pages see (content.ts) go to the threads hub as `look`
// facts (apps/sidebar/src/shared/looks.ts), over the tailnet. While the hub can't be reached they're
// kept, in order, and sent with the next; a minute's alarm tries again (the worker sleeps between
// events, so no timers of its own). It keeps today's too, for the pages' totals (today.ts), and
// reloads itself when a redeploy lands (fresh.ts), and knows where the side panel's open
// (panelstate.ts). And, for now, it watches a page or two for a
// change (watching.ts).
import { newId } from "../../../apps/sidebar/src/shared/ids";
import type { Draft, Ev } from "../../../apps/sidebar/src/shared/events";
import { intoOpenTabs, reloadIfRebuilt } from "./fresh";
import { panelAsked, rankAsked, sawPage, stashPage, tabAsked } from "./panelstate";
import type { Said } from "./looking";
import { totalOf, withLook, type Today } from "./today";
import { onWatched, RELOAD_MINUTES, reloadWatched } from "./watching";

const HUB = "http://neutron:9330";
const DEVICE = "chrome";
const MAX_KEPT = 5000;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/** A look from a page, checked: what crosses from a page starts as unknown. */
function lookOf(v: unknown): Said | null {
  if (!isRecord(v) || v.type !== "look") return null;
  const { id, app, from, to } = v;
  if (typeof id !== "string" || typeof app !== "string" || typeof from !== "number" || typeof to !== "number") {
    return null;
  }
  return { id, app, from, to, over: v.over === true };
}

/** A fact, stamped as this device's. */
const stamped = (d: Draft): Ev => ({
  id: newId(),
  v: 1,
  at: new Date().toISOString(),
  actor: "context",
  device: DEVICE,
  ...d,
});

/** The fact a look is. */
function factOf(l: Said): Ev {
  const [from, to] = [new Date(l.from).toISOString(), new Date(l.to).toISOString()];
  return stamped({ type: "look", data: { id: l.id, app: l.app, from, to, ...(l.over ? { over: true } : {}) } });
}

async function today(): Promise<Today | undefined> {
  return (await chrome.storage.local.get<{ today?: Today }>("today")).today;
}

let keeping: Promise<void> = Promise.resolve();

/** Today's looks, with this one said (one at a time: tabs say theirs together). */
function keep(l: Said): Promise<void> {
  keeping = keeping.then(async () => {
    await chrome.storage.local.set({ today: withLook(await today(), l, Date.now()) });
  });
  return keeping;
}

async function kept(): Promise<Ev[]> {
  const got = await chrome.storage.local.get<{ queue?: Ev[] }>("queue");
  return got.queue ?? [];
}

let sending: Promise<void> = Promise.resolve();

/** Everything kept, then `ev`, to the hub; kept again if it can't be reached. One at a time. */
function send(ev?: Ev): Promise<void> {
  sending = sending.then(async () => {
    const queue = [...(await kept()), ...(ev ? [ev] : [])].slice(-MAX_KEPT);
    if (!queue.length) return;
    try {
      const res = await fetch(`${HUB}/events`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ events: queue }),
      });
      if (!res.ok) throw new Error(String(res.status));
      await chrome.storage.local.set({ queue: [] });
    } catch {
      await chrome.storage.local.set({ queue });
    }
  });
  return sending;
}

/** A page asks today's time on its app, less its own look. */
function askOf(v: unknown): { app: string; except: string | null } | null {
  if (!isRecord(v) || v.type !== "total" || typeof v.app !== "string") return null;
  return { app: v.app, except: typeof v.except === "string" ? v.except : null };
}

/** Facts in one batch, after anything kept. */
function sendAll(drafts: Draft[]): void {
  for (const d of drafts) void send(stamped(d));
}

chrome.runtime.onMessage.addListener((msg: unknown, sender, respond) => {
  if (panelAsked(msg, sender, respond)) return true; // answered later
  if (sawPage(msg, sender) || tabAsked(msg, sender)) return false;
  if (stashPage(msg, sender, respond)) return true; // answered once kept
  if (rankAsked(msg, sender, respond)) return true; // answered by the panel
  void onWatched(msg, sendAll);
  const look = lookOf(msg);
  if (look) {
    void keep(look);
    void send(factOf(look));
    return false;
  }
  const ask = askOf(msg);
  if (!ask) return false;
  void keeping.then(today).then((t) => {
    respond(totalOf(t, ask.app, ask.except, Date.now()));
  });
  return true; // answered later
});

void chrome.alarms.create("send", { periodInMinutes: 1 });
void chrome.alarms.create("watch", { periodInMinutes: RELOAD_MINUTES });
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === "watch") return void reloadWatched();
  void send();
  void reloadIfRebuilt();
});
void reloadIfRebuilt(); // (notes the build it started with)
chrome.runtime.onInstalled.addListener(() => void intoOpenTabs());
