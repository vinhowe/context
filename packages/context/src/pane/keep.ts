// What a pane keeps from the pages you look at (the content script says, through the service
// worker, to the panel in the page's window: panelstate.ts): Scrolling, a video or post you went
// ahead with ("saw"); Stash, one you stashed for later ("stash", the tab closed once it's kept).
// Each as `[title](url)`, an entry like any other, selected, so i or e edits it at once; the same
// address isn't kept twice (in Scrolling, in a day). Into the thread the pane holds (place.svelte.ts);
// none yet, one is made with its first entry, kept out of planning (open, on false), in the same
// step, and held; with several by the name and none chosen yet, nothing's kept.
import { newId } from "$shared/ids";
import { dayOf } from "$shared/plan";
import { addEntry } from "$lib/actions";
import { selectEntry } from "$lib/selection.svelte";
import { store } from "$lib/store.svelte";
import { holdThread, place } from "./place.svelte";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/** A link in markdown, its words' brackets escaped. */
const linkFor = (title: string, url: string): string => `[${title.replace(/([[\]\\])/g, "\\$1")}](${url})`;

/** Which pane keeps which pages, and whether once a day (else once). */
const KEEPS: Partial<Record<string, { kind: string; daily: boolean }>> = {
  scrolling: { kind: "saw", daily: true },
  stash: { kind: "stash", daily: false },
};

/** Already kept there: the same address, today (or ever). */
function kept(thread: string, url: string, daily: boolean): boolean {
  const today = dayOf(Date.now());
  return store.model
    .members(thread)
    .some((e) => e.text.includes(url) && (!daily || dayOf(Date.parse(e.createdAt)) === today));
}

async function keep(name: string, url: string, title: string, daily: boolean): Promise<void> {
  if (place.choices.length) throw new Error("which thread is it?");
  const thread = place.id;
  if (thread && kept(thread, url, daily)) return;
  const id = thread ?? newId();
  const made = thread
    ? []
    : [
        { type: "create" as const, data: { entry: id, text: name } },
        { type: "open" as const, data: { entry: id, on: false } },
      ];
  const entry = await addEntry(linkFor(title, url), [id], { before: made });
  if (!thread) holdThread(id);
  selectEntry(entry);
}

/** Pages told for this pane (`hold`), kept if they're this window's; answered once kept. */
export async function keepFor(hold: string): Promise<void> {
  const k = KEEPS[hold];
  if (!k) return;
  const w = (await chrome.windows.getCurrent()).id;
  chrome.runtime.onMessage.addListener((msg: unknown, _sender, respond) => {
    if (!isRecord(msg) || msg.type !== k.kind || msg.windowId !== w) return false;
    if (typeof msg.url !== "string" || typeof msg.title !== "string") return false;
    keep(hold, msg.url, msg.title, k.daily).then(
      () => respond(true),
      () => respond(false),
    );
    return true; // answered once kept
  });
}
