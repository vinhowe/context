// The off-ramp's "this or that?" (offramp.ts on a feed), answered by the Reading pane, which has the
// log. What's filed under "reading" is offered up (the user's word): each of its threads, "reading"
// itself and every sub-thread at any depth, is a list of its own, its entries compared only with
// each other; a pair is asked from one of them, picked in proportion to its size (a list needs two
// to compare). The pair to ask next by the sidebar's shared rules (ranking.ts nextPair), a page of
// that list as it ranks now (ranked), and the choices, gathered into one `compare` fact per list a
// sitting (docs/compare.md): written when it ends (the feed left or let through, the panel closed)
// or every 25 choices, never one a choice; until then, what's asked and the top count them.
import { isThread, titleOf, type Entry, type Id } from "$shared/model";
import { nextPair, ranked } from "$shared/ranking";
import { store } from "$lib/store.svelte";
import { threadNamed } from "./place.svelte";
import { previewOf, type Preview } from "./preview";
import { firstLink, ownWords, pieces } from "./words";

/** The thread whose lists the off-ramp ranks (it and every thread in it). */
const OFFERED = "reading";
const EVERY = 25;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/** An entry as the off-ramp shows it: its words as written, cut at their links, and the first
 *  address they link to. */
const shown = (e: Entry): { id: Id; words: ReturnType<typeof pieces>; url: string | null } => ({
  id: e.id,
  words: pieces(e.text),
  url: firstLink(e.text),
});

/** The lists under OFFERED with two or more to compare, each with how many (nothing private). */
function lists(): { thread: Entry; size: number }[] {
  const m = store.model;
  const root = threadNamed(OFFERED);
  if (!root) return [];
  const hidden = m.privacy.scope(m);
  const all: Entry[] = [];
  const walk = (t: Entry): void => {
    if (all.includes(t) || hidden.has(t.id)) return;
    all.push(t);
    for (const e of m.members(t.id)) if (isThread(e) && !e.deleted) walk(e);
  };
  walk(root);
  return all.map((thread) => ({ thread, size: ranked(m, thread.id).length })).filter((l) => l.size >= 2);
}

/** A list to ask from, in proportion to its size. */
function aList(): Entry | undefined {
  const all = lists();
  let at = Math.random() * all.reduce((n, l) => n + l.size, 0);
  return all.find((l) => (at -= l.size) < 0)?.thread ?? all.at(-1)?.thread;
}

/** This sitting's choices, by list. */
const sitting = new Map<Id, { items: Id[]; picks: number[] }>();

/** The sitting so far, a fact for each list it chose in (and a new one begins). */
async function write(): Promise<void> {
  const facts = [...sitting].map(([thread, s]) => ({ type: "compare" as const, data: { thread, ...s } }));
  sitting.clear();
  if (facts.length) await store.append(facts);
}

function pick(thread: Id, won: Id, lost: Id): void {
  let s = sitting.get(thread);
  if (!s) sitting.set(thread, (s = { items: [], picks: [] }));
  const { items } = s;
  const at = (id: Id): number => {
    const i = items.indexOf(id);
    return i >= 0 ? i : items.push(id) - 1;
  };
  s.picks.push(at(won), at(lost));
  if ([...sitting.values()].reduce((n, x) => n + x.picks.length / 2, 0) >= EVERY) void write();
}

/** The pair just asked, as the feed says it, if it does. */
function lastOf(v: unknown): [Id, Id] | undefined {
  if (!Array.isArray(v)) return undefined;
  const [a, b] = v as unknown[];
  return typeof a === "string" && typeof b === "string" ? [a, b] : undefined;
}

/** An entry as a card: as shown, with its first link's preview (picture, site, icon), and the
 *  page's description only when the entry has no words of its own. */
async function carded(e: Entry): Promise<ReturnType<typeof shown> & Preview> {
  const s = shown(e);
  const { description, ...p } = s.url ? await previewOf(s.url) : {};
  return { ...p, ...s, ...(description && !ownWords(e.text) ? { description } : {}) };
}

/** The next pair, as the off-ramp shows it (null: too few to compare). */
async function pairAfter(thread: Entry, last: [Id, Id] | undefined): Promise<unknown> {
  const pair = nextPair(store.model, thread.id, last, sitting.get(thread.id));
  if (!pair) return null;
  const [a, b] = await Promise.all([carded(pair[0]), carded(pair[1])]);
  return { thread: thread.id, list: titleOf(thread), a, b };
}

/** How many of the ranked list a page of the off-ramp's "top so far" shows. */
const PAGE = 5;

/** A page of the list, best first: the off-ramp's "top so far". */
function topPage(thread: Entry, page: number): unknown {
  const all = ranked(store.model, thread.id, sitting.get(thread.id));
  const pages = Math.max(1, Math.ceil(all.length / PAGE));
  const at = Math.min(Math.max(0, page), pages - 1);
  const items = all
    .slice(at * PAGE, at * PAGE + PAGE)
    .map((r) => ({ words: pieces(r.entry.text.split("\n")[0] ?? "") }));
  return { items, page: at, pages, first: at * PAGE + 1, list: titleOf(thread) };
}

/** A list the feed names (as its pair came), if it's one of them. */
function listNamed(v: unknown): Entry | undefined {
  return typeof v === "string" ? lists().find((l) => l.thread.id === v)?.thread : undefined;
}

/** What a feed asks: the next pair, a page of a list's top, a choice, or that the sitting's over. */
function answer(msg: Record<string, unknown>): unknown {
  if (msg.type === "pair?") {
    const list = aList();
    return list ? pairAfter(list, lastOf(msg.last)) : null;
  }
  if (msg.type === "sitting over") {
    void write();
    return true;
  }
  const list = listNamed(msg.thread);
  if (!list) return null;
  if (msg.type === "top?") return topPage(list, typeof msg.page === "number" ? msg.page : 0);
  if (msg.type === "pick") picked(list, msg);
  return true;
}

/** A choice in `list`, as the feed says it. */
function picked(list: Entry, msg: Record<string, unknown>): void {
  if (typeof msg.won === "string" && typeof msg.lost === "string") pick(list.id, msg.won, msg.lost);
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
