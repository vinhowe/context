// The off-ramp's "this or that?" (offramp.ts on a feed), answered by the Reading pane, which has the
// log: the pair to ask next from the list (ranking.ts nextPair, the sidebar's shared rules), and the
// choices, gathered into one `compare` fact per sitting (docs/compare.md): written when the sitting
// ends (the feed left or let through, the panel closed) or every 25 choices, never one a choice.
import { titleOf, type Entry, type Id } from "$shared/model";
import { nextPair } from "$shared/ranking";
import { store } from "$lib/store.svelte";
import { threadNamed } from "./place.svelte";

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

/** The next pair, as the off-ramp shows it (null: too few to compare). */
function pairAfter(thread: Entry, last: [Id, Id] | undefined): unknown {
  const pair = nextPair(store.model, thread.id, last);
  return pair ? { list: titleOf(thread), a: shown(pair[0]), b: shown(pair[1]) } : null;
}

/** What a feed asks: the next pair, a choice, or that the sitting's over. */
function answer(msg: Record<string, unknown>): unknown {
  const thread = threadNamed(LIST);
  if (!thread) return null;
  if (msg.type === "pair?") return pairAfter(thread, lastOf(msg.last));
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
    if (!isRecord(msg) || msg.windowId !== w || !["pair?", "pick", "sitting over"].includes(String(msg.type))) {
      return false;
    }
    void loaded().then(() => {
      respond(answer(msg));
    });
    return true; // answered once the log's in
  });
  addEventListener("pagehide", () => void write());
}
