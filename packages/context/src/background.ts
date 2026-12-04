// Context's service worker: the facts its pages and panes make that aren't the panel's own go to
// the threads hub in vocabulary 2 (apps/sidebar/docs/vocabulary.md; the panel's panes write
// through their own store). While the hub can't be reached they're kept, in order, and sent with
// the next; a minute's alarm tries again (the worker sleeps between events, so no timers of its
// own). It reloads itself when a redeploy lands (fresh.ts), and knows where the side panel's open
// (panelstate.ts).
import type { Ev } from "../../../apps/sidebar/src/shared/events";
import { HUB_HTTP_URL } from "./config";
import { intoOpenTabs, reloadIfRebuilt } from "./fresh";
import { panelAsked, rankAsked, sawPage, stashPage, tabAsked } from "./panelstate";

const MAX_KEPT = 5000;

async function kept(): Promise<Ev[]> {
  const got = await chrome.storage.local.get<{ outbox?: Ev[] }>("outbox");
  return got.outbox ?? [];
}

let sending: Promise<void> = Promise.resolve();

/** Everything kept, then `ev`, to the hub; kept again if it can't be reached. One at a time. */
function send(ev?: Ev): Promise<void> {
  sending = sending.then(async () => {
    const queue = [...(await kept()), ...(ev ? [ev] : [])].slice(-MAX_KEPT);
    if (!queue.length) return;
    try {
      const res = await fetch(`${HUB_HTTP_URL}/events`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ events: queue }),
      });
      if (!res.ok) throw new Error(String(res.status));
      await chrome.storage.local.set({ outbox: [] });
    } catch {
      await chrome.storage.local.set({ outbox: queue });
    }
  });
  return sending;
}

chrome.runtime.onMessage.addListener((msg: unknown, sender, respond) => {
  if (panelAsked(msg, sender, respond)) return true; // answered later
  if (sawPage(msg, sender) || tabAsked(msg, sender)) return false;
  if (stashPage(msg, sender, respond)) return true; // answered once kept
  if (rankAsked(msg, sender, respond)) return true; // answered by the panel
  return false;
});

void chrome.alarms.create("send", { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(() => {
  void send();
  void reloadIfRebuilt();
});
void reloadIfRebuilt(); // (notes the build it started with)
chrome.runtime.onInstalled.addListener(() => {
  // (What the build before vocabulary 2 kept: its unsent looks, which the hub refuses, and today's.)
  void chrome.storage.local.remove(["queue", "today"]);
  void intoOpenTabs();
});
