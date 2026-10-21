// The off-ramp's "this or that?" (offramp.ts on a feed), answered by the Reading pane, which has the
// log. What's filed under "reading" (the thread the pane holds: place.svelte.ts) is offered up (the
// user's word): every entry in it, at any depth (its threads' too, but not a private one's), one
// list, scored as reading's. The pair to ask next
// by the sidebar's shared rules (ranking.ts nextPair), a page of the list as it ranks now (ranked),
// and the choices, gathered into one `compare` fact a sitting (docs/compare.md): written when it
// ends (the feed left or let through, the panel closed) or every 25 choices, never one a choice;
// until then, what's asked and the top count them. No pair is shown twice, in any of the window's
// tabs, while there are others (kept for the browser's session), and at random among the few that
// would teach most.
import { isThread, titleOf, type Entry, type Id } from "$shared/model";
import { nextPair, ranked, type Asking } from "$shared/ranking";
import { store } from "$lib/store.svelte";
import { place } from "./place.svelte";
import { previewOf, type Preview } from "./preview";
import { firstLink, ownWords, pieces } from "./words";

const EVERY = 25;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/** An entry as the off-ramp shows it: its words as written, cut at their links, and the first
 *  address they link to. */
const shown = (e: Entry): { id: Id; words: ReturnType<typeof pieces>; url: string | null } => ({
  id: e.id,
  words: pieces(e.text),
  url: firstLink(e.text),
});

/** The thread the Reading pane holds, if it's there. */
const held = (): Entry | undefined => (place.id ? store.model.entries.get(place.id) : undefined);

/** Reading, and everything in it at any depth (nothing private; each once), with the thread each
 *  was found in (a card's collector line names it). */
function reading(): { list: Entry; among: Entry[]; in: Map<Id, Entry> } | null {
  const m = store.model;
  const list = held();
  if (!list) return null;
  const hidden = m.privacy.scope(m);
  const among = new Set<Entry>();
  const found = new Map<Id, Entry>();
  const seen = new Set<Id>();
  const walk = (t: Entry): void => {
    if (seen.has(t.id) || hidden.has(t.id)) return;
    seen.add(t.id);
    for (const e of m.members(t.id)) {
      if (isThread(e)) walk(e);
      else if (!hidden.has(e.id) && !among.has(e)) {
        among.add(e);
        found.set(e.id, t);
      }
    }
  };
  walk(list);
  return { list, among: [...among], in: found };
}

/** This sitting's choices, not yet a fact. */
let sitting: { items: Id[]; picks: number[] } | null = null;

/** The sitting so far, as one fact (and a new one begins). */
async function write(): Promise<void> {
  const s = sitting;
  const list = held();
  sitting = null;
  if (s?.picks.length && list) await store.append([{ type: "compare", data: { thread: list.id, ...s } }]);
}

function pick(won: Id, lost: Id): void {
  const s = (sitting ??= { items: [], picks: [] });
  const at = (id: Id): number => {
    const i = s.items.indexOf(id);
    return i >= 0 ? i : s.items.push(id) - 1;
  };
  s.picks.push(at(won), at(lost));
  if (s.picks.length / 2 >= EVERY) void write();
}

/** The pairs shown so far, in any of this window's tabs (the latest OFFERED): each tab opened gets
 *  a pair none has had, while there are others. */
const offered: [Id, Id][] = [];
const OFFERED = 300;
/** Kept for the browser's session, so a panel opened again doesn't start over (and repeat itself). */
const OFFERED_KEY = "offered";
const isPair = (v: unknown): v is [Id, Id] =>
  Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === "string");
void chrome.storage.session.get(OFFERED_KEY).then((got) => {
  const v: unknown = got[OFFERED_KEY];
  if (Array.isArray(v)) offered.unshift(...v.filter(isPair).slice(-OFFERED));
});

/** How the list is asked about now: everything in reading, this sitting's choices counted. */
const asking = (r: { among: Entry[] }, last?: [Id, Id]): Asking => ({
  among: r.among,
  going: sitting ?? undefined,
  last,
  shown: offered,
  rand: Math.random,
});

/** The pair just asked, as the feed says it, if it does. */
function lastOf(v: unknown): [Id, Id] | undefined {
  if (!Array.isArray(v)) return undefined;
  const [a, b] = v as unknown[];
  return typeof a === "string" && typeof b === "string" ? [a, b] : undefined;
}

/** An entry as a card: as shown, with its first link's preview (picture, site, icon), the page's
 *  description only when the entry has no words of its own, and the list it's in. */
async function carded(e: Entry, list: Entry | undefined): Promise<ReturnType<typeof shown> & Preview> {
  const s = shown(e);
  const { description, ...p } = s.url ? await previewOf(s.url) : {};
  const from = list ? { from: titleOf(list) } : {};
  return { ...p, ...s, ...from, ...(description && !ownWords(e.text) ? { description } : {}) };
}

/** The next pair, as the off-ramp shows it (null: too few to compare). */
async function pairAfter(last: [Id, Id] | undefined): Promise<unknown> {
  const r = reading();
  const pair = r && nextPair(store.model, r.list.id, asking(r, last));
  if (!pair) return null;
  offered.push([pair[0].id, pair[1].id]);
  if (offered.length > OFFERED) offered.shift();
  void chrome.storage.session.set({ [OFFERED_KEY]: offered });
  const [a, b] = await Promise.all([carded(pair[0], r.in.get(pair[0].id)), carded(pair[1], r.in.get(pair[1].id))]);
  return { a, b };
}

/** How many of the ranked list a page of the off-ramp's "top so far" shows. */
const PAGE = 5;

/** A page of the list, best first: the off-ramp's "top so far". */
function topPage(page: number): unknown {
  const r = reading();
  if (!r) return null;
  const all = ranked(store.model, r.list.id, asking(r));
  const pages = Math.max(1, Math.ceil(all.length / PAGE));
  const at = Math.min(Math.max(0, page), pages - 1);
  const items = all
    .slice(at * PAGE, at * PAGE + PAGE)
    .map((x) => ({ words: pieces(x.entry.text.split("\n")[0] ?? "") }));
  return { items, page: at, pages, first: at * PAGE + 1, list: titleOf(r.list) };
}

/** What a feed asks: the next pair, a page of the top, a choice, or that the sitting's over. */
function answer(msg: Record<string, unknown>): unknown {
  if (msg.type === "pair?") return pairAfter(lastOf(msg.last));
  if (msg.type === "top?") return topPage(typeof msg.page === "number" ? msg.page : 0);
  if (msg.type === "pick" && typeof msg.won === "string" && typeof msg.lost === "string") pick(msg.won, msg.lost);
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
