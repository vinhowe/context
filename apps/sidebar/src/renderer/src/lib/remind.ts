// The reminders due on this device (report.ts: the device that said one is the one that asks), as
// notifications (main/remind.ts shows each once): looked at every few seconds and as facts arrive.
// Only those due while this page is open; one due before shows at its row instead. A reply there
// is the day's answer, written as the answer line writes it.
import { sidebar } from "$lib/ipc";
import { answerDrafts } from "$shared/daythreads";
import type { RemindUp } from "$shared/ipc";
import { titleOf, type Id, type Model } from "$shared/model";
import { dayOf } from "$shared/plan";
import { store } from "./store.svelte";

/** How often to look (a timer would sleep with the Mac and wake late). */
const LOOK_MS = 15_000;

/** Its line, and what was predicted, unless it's in a private thread. */
function said(m: Model, entry: Id): { title: string; body: string } {
  if (m.privacy.scope(m).has(entry)) return { title: "How did it go?", body: "" };
  const predicted = m.predictions.of(entry);
  return { title: titleOf(m.get(entry)), body: predicted ? `You predicted: ${predicted}` : "How did it go?" };
}

function due(m: Model, device: string, since: number, now: number): RemindUp[] {
  return m.reports.allReminders().flatMap(([entry, r]) => {
    const at = Date.parse(r.at);
    if (r.device !== device || at > now || at < since) return [];
    return [{ key: `${entry} ${r.at}`, entry, day: dayOf(at), ...said(m, entry) }];
  });
}

export function watchReminders(): () => void {
  const since = Date.now();
  const look = () => {
    sidebar.remindUp(due(store.model, store.device, since, Date.now()));
  };
  const timer = setInterval(look, LOOK_MS);
  const stopFacts = store.onFacts(look);
  const stopSaid = sidebar.onRemindSaid((r) => store.append(answerDrafts(store.model, r)));
  return () => {
    clearInterval(timer);
    stopFacts();
    stopSaid();
  };
}
