// A page you looked at, kept in Scrolling (the user: a video watched, a post looked at, its link
// dumped there): `[title](url)`, an entry like any other, selected, so i or e edits it at once. The
// same address isn't kept twice in a day. Only the Scrolling pane of the panel in the page's window
// keeps it (the service worker says which window: panelstate.ts sawPage).
import { dayOf } from "$shared/plan";
import { addEntry } from "$lib/actions";
import { selectEntry } from "$lib/selection.svelte";
import { store } from "$lib/store.svelte";
import { view } from "$lib/view.svelte";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/** A link in markdown, its words' brackets escaped. */
const linkFor = (title: string, url: string): string => `[${title.replace(/([[\]\\])/g, "\\$1")}](${url})`;

async function keep(url: string, title: string): Promise<void> {
  const thread = view.current;
  if (!thread) return;
  const today = dayOf(Date.now());
  const m = store.model;
  if (m.members(thread.id).some((e) => e.text.includes(url) && dayOf(Date.parse(e.createdAt)) === today)) return;
  const id = await addEntry(linkFor(title, url), [thread.id]);
  selectEntry(id);
}

/** Pages told by the service worker, kept if they're this window's. */
export async function keepPages(): Promise<void> {
  const w = (await chrome.windows.getCurrent()).id;
  chrome.runtime.onMessage.addListener((msg: unknown) => {
    if (!isRecord(msg) || msg.type !== "saw" || msg.windowId !== w) return;
    if (typeof msg.url === "string" && typeof msg.title === "string") void keep(msg.url, msg.title);
  });
}
