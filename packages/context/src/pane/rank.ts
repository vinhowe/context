// The off-ramp's "this or that?" (offramp.ts on a feed), answered by the Reading pane, which has the
// log: the pair to ask next from the list (ranking.ts nextPair, the sidebar's shared rules), a page
// of the list as it ranks now (ranked), and the
// choices, gathered into one `compare` fact per sitting (docs/compare.md): written when the sitting
// ends (the feed left or let through, the panel closed) or every 25 choices, never one a choice.
import { titleOf, type Entry, type Id } from "$shared/model";
import { nextPair, ranked } from "$shared/ranking";
import { store } from "$lib/store.svelte";
import { threadNamed } from "./place.svelte";
import { previewOf, type Preview } from "./preview";

/** The list the off-ramp ranks. */
const LIST = "research reading";
const EVERY = 25;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/** An entry as the off-ramp shows it: its words, and the address it links to, if any. */
function shown(e: Entry): { id: Id; title: string; url: string | null } {
  const md = /\[((?:\\.|[^\]\\])+)\]\((https?:\/\/[^\s)]+)\)/.exec(e.text);
  const bare = /https?:\/\/[^\s)]+/.exec(e.text);
  const title = md?.[1]?.replace(/\\(.)/g, "$1") ?? titleOf(e);
  return { id: e.id, title, url: md?.[2] ?? bare?.[0] ?? null };
}

let sitting: { thread: Id; items: Id[]; picks: number[] } | null = null;

/** The sitting so far, as one fact (and a new one begins). */
async function write(): Promise<void> {
  const s = sitting;
  sitting = null;
  if (s?.picks.length) await store.append([{ type: "compare", data: s }]);
}

function pick(thread: Id, won: Id, lost: Id): void {
  sitting ??= { thread, items: [], picks: [] };
  const s = sitting;
  const at = (id: Id): number => {
    const i = s.items.indexOf(id);
    return i >= 0 ? i : s.items.push(id) - 1;
  };
  s.picks.push(at(won), at(lost));
  if (s.picks.length / 2 >= EVERY) void write();
}

/** The pair just asked, as the feed says it, if it does. */
function lastOf(v: unknown): [Id, Id] | undefined {
  if (!Array.isArray(v)) return undefined;
  const [a, b] = v as unknown[];
  return typeof a === "string" && typeof b === "string" ? [a, b] : undefined;
}

/** An entry as a card: as shown, with its link's preview (picture, description, site, icon). */
async function carded(e: Entry): Promise<ReturnType<typeof shown> & Preview> {
  const s = shown(e);
  const p = s.url ? await previewOf(s.url) : {};
  return { ...p, ...s };
}

/** The next pair, as the off-ramp shows it (null: too few to compare). */
async function pairAfter(thread: Entry, last: [Id, Id] | undefined): Promise<unknown> {
  const pair = nextPair(store.model, thread.id, last);
  if (!pair) return null;
  const [a, b] = await Promise.all([carded(pair[0]), carded(pair[1])]);
  return { list: titleOf(thread), a, b };
}

/** How many of the ranked list a page of the off-ramp's "top so far" shows. */
const PAGE = 5;

/** A page of the list, best first: the off-ramp's "top so far". */
function topPage(thread: Entry, page: number): unknown {
  const all = ranked(store.model, thread.id);
  const pages = Math.max(1, Math.ceil(all.length / PAGE));
  const at = Math.min(Math.max(0, page), pages - 1);
  const items = all.slice(at * PAGE, at * PAGE + PAGE).map((r) => shown(r.entry));
  return { items, page: at, pages, first: at * PAGE + 1 };
}

/** What a feed asks: the next pair, a page of the top, a choice, or that the sitting's over. */
function answer(msg: Record<string, unknown>): unknown {
  const thread = threadNamed(LIST);
  if (!thread) return null;
  if (msg.type === "pair?") return pairAfter(thread, lastOf(msg.last));
  if (msg.type === "top?") return topPage(thread, typeof msg.page === "number" ? msg.page : 0);
  if (msg.type === "pick" && typeof msg.won === "string" && typeof msg.lost === "string")
    pick(thread.id, msg.won, msg.lost);
  if (msg.type === "sitting over") void write();
  return true;
}

/** Once the log is in: a feed can ask the moment the panel opens, before it is. */
async function loaded(): Promise<void> {
  for (let i = 0; i < 100 && !store.ready; i++) await new Promise((r) => setTimeout(r, 100));
}

/** In the Reading pane: answers this window's feeds, and writes what's gathered if the panel goes. */
export async function rankFor(hold: string): Promise<void> {
  if (hold !== "reading") return;
  const w = (await chrome.windows.getCurrent()).id;
  chrome.runtime.onMessage.addListener((msg: unknown, _sender, respond) => {
    if (!isRecord(msg) || msg.windowId !== w || !["pair?", "top?", "pick", "sitting over"].includes(String(msg.type))) {
      return false;
    }
    void loaded()
      .then(() => answer(msg))
      .then(respond);
    return true; // answered once the log's in
  });
  addEventListener("pagehide", () => void write());
}
