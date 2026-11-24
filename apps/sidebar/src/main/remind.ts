// Asking about a challenge (challenge.ts, report.ts in shared): when a reminder this device said
// comes due, a notification, its line and what you predicted (not a private one's words). A reply
// there is the answer for the day it asked on, however much later it's written (as the phone's
// ping answers), as the answer line writes it; a click opens the sidebar at it, its answer line
// open; once the reminder's answered or changed, wherever, it goes. Only those due while it's running: one due before shows at its row instead.
import { Notification } from "electron";
import { answerDrafts } from "$shared/daythreads";
import { titleOf, type Id } from "$shared/model";
import { dayOf } from "$shared/plan";
import type { Draft } from "$shared/model";
import type { EventLog } from "./store.js";

/** How often to look (a timer would sleep with the Mac and wake late). */
const LOOK_MS = 15_000;

/** Its line, and what was predicted, unless it's in a private thread. */
function said(log: EventLog, entry: Id): { title: string; body: string } {
  const m = log.model;
  if (m.privacy.scope(m).has(entry)) return { title: "How did it go?", body: "" };
  const predicted = m.predictions.of(entry);
  return { title: titleOf(m.get(entry)), body: predicted ? `You predicted: ${predicted}` : "How did it go?" };
}

export function watchReminders(log: EventLog, open: (entry: Id) => void, commit: (drafts: Draft[]) => void): void {
  if (!Notification.isSupported()) return;
  const since = Date.now();
  /** Each reminder asked, by entry and time; and the notifications up, by the same. */
  const asked = new Set<string>();
  const up = new Map<string, Notification>();
  const ask = (entry: Id, key: string, day: string): void => {
    const n = new Notification({ ...said(log, entry), hasReply: true, replyPlaceholder: "How it went" });
    up.set(key, n);
    n.on("reply", (_e, words) => {
      if (words.trim()) commit(answerDrafts(log.model, { entry, day, words: words.trim() }));
    });
    n.on("click", () => {
      open(entry);
    });
    n.on("close", () => up.delete(key));
    n.show();
  };
  setInterval(() => {
    const now = Date.now();
    for (const [entry, r] of log.model.reports.allReminders()) {
      const at = Date.parse(r.at);
      const key = `${entry} ${r.at}`;
      if (r.device !== log.device || at > now || at < since || asked.has(key)) continue;
      asked.add(key);
      ask(entry, key, dayOf(at));
    }
  }, LOOK_MS);
  log.onChange(() => {
    for (const [key, n] of up) {
      const [entry = "", at] = key.split(" ");
      if (log.model.reports.reminder(entry)?.at !== at) n.close();
    }
  });
}
