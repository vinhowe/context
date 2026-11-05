// Asking about a card (report.ts in shared): when a reminder this device said comes due, a
// notification with the card's words (not a private one's). A reply there is that day's report; a
// click opens the table at the card; once the reminder's answered or changed, wherever, it goes.
// Only those due while it's running: one due before is shown at the band instead.
import { Notification } from "electron";
import { plainWords } from "$shared/cohere";
import type { Id } from "$shared/model";
import { dayOf } from "$shared/plan";
import { reportDrafts } from "$shared/report";
import type { EventLog } from "./store.js";

/** How often to look (a timer would sleep with the Mac and wake late). */
const LOOK_MS = 15_000;

/** The card's words, unless it's in a private thread. */
function wordsOf(log: EventLog, entry: Id): string {
  const m = log.model;
  if (m.privacy.scope(m).has(entry)) return "A card is asking";
  return plainWords(m.get(entry)?.text ?? "");
}

export function watchReminders(log: EventLog, open: (entry: Id) => void): void {
  if (!Notification.isSupported()) return;
  const since = Date.now();
  /** Each reminder asked, by entry and time; and the notifications up, by the same. */
  const asked = new Set<string>();
  const up = new Map<string, Notification>();
  const ask = (entry: Id, key: string): void => {
    const n = new Notification({
      title: "How did it go?",
      body: wordsOf(log, entry),
      hasReply: true,
      replyPlaceholder: "How it went",
    });
    up.set(key, n);
    n.on("reply", (_e, words) => {
      if (words.trim()) log.append(reportDrafts(log.model, entry, dayOf(Date.now()), words.trim()));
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
      ask(entry, key);
    }
  }, LOOK_MS);
  log.onChange(() => {
    for (const [key, n] of up) {
      const [entry = "", at] = key.split(" ");
      if (log.model.reports.reminder(entry)?.at !== at) n.close();
    }
  });
}
