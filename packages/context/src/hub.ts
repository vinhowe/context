// Direct HTTP hub client for Context's MV3 service worker: incrementally replays events into the
// shared in-memory Model (no LiveStore, SQLite, Svelte, or side panel) to power Stash/Scrolling
// writes and the off-ramp's TrueSkill reading-list comparisons.
import type { Draft, Ev, Id } from "$shared/events";
import { newId } from "$shared/ids";
import { isThread, Model, titleOf, type Entry } from "$shared/model";
import { linkText } from "$shared/pagemeta";
import { dayOf } from "$shared/plan";
import { nextPair, ranked, type Asking } from "$shared/ranking";
import { HUB_HTTP_URL } from "./config";
import { firstLink, ownWords, pieces } from "./words";

interface Preview {
  title?: string;
  description?: string;
  site?: string;
  image?: string;
  icon?: string;
}

const MAX_OUTBOX = 5000;
const MAX_IMAGE = 800 * 1024;
const OFFERED_CAP = 300;
const FLUSH_EVERY = 25;
const PAGE_SIZE = 5;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const str = (v: Record<string, unknown>, k: string): string | undefined =>
  typeof v[k] === "string" ? v[k] : undefined;
const isPair = (v: unknown): v is [Id, Id] =>
  Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === "string");

let model = new Model();
let seq = 0;
let hubId: string | null = null;
let syncing: Promise<void> | null = null;
let sending: Promise<void> = Promise.resolve();
let sitting: { items: Id[]; picks: number[] } | null = null;
const offered: [Id, Id][] = [];
const previews = new Map<string, Promise<Preview>>();
const pictures = new Map<string, Promise<string | undefined>>();

function threadByName(name: string): Entry | undefined {
  const key = name.trim().toLowerCase();
  let best: Entry | undefined;
  for (const e of model.entries.values()) {
    if (e.deleted || !isThread(e) || titleOf(e).toLowerCase() !== key) continue;
    if (!best || e.createdAt > best.createdAt) best = e;
  }
  return best;
}

function readingPool(root: Entry): { among: Entry[]; inMap: Map<Id, Entry> } {
  const among = new Set<Entry>();
  const inMap = new Map<Id, Entry>();
  const seen = new Set<Id>();
  const walk = (t: Entry): void => {
    if (seen.has(t.id) || model.privacy.has(t.id)) return;
    seen.add(t.id);
    for (const e of model.members(t.id)) {
      if (isThread(e)) walk(e);
      else if (!model.privacy.has(e.id) && !among.has(e)) {
        among.add(e);
        inMap.set(e.id, t);
      }
    }
  };
  walk(root);
  return { among: [...among], inMap };
}

async function loadSession(): Promise<void> {
  if (offered.length > 0 || sitting !== null) return;
  const got: Record<string, unknown> = await chrome.storage.session.get(["offered", "sitting"]).catch(() => ({}));
  if (Array.isArray(got.offered)) offered.push(...got.offered.filter(isPair).slice(-OFFERED_CAP));
  if (isRecord(got.sitting) && Array.isArray(got.sitting.items) && Array.isArray(got.sitting.picks)) {
    sitting = { items: got.sitting.items as Id[], picks: got.sitting.picks as number[] };
  }
}

function applySyncBatch(body: { events?: Ev[]; seq?: number; hub?: string }): "more" | "done" {
  const hub = body.hub ?? null;
  if (hub && hubId && hub !== hubId) {
    model = new Model();
    seq = 0;
    hubId = hub;
    return "more";
  }
  hubId ??= hub;
  const events = body.events ?? [];
  model.applyAll(events);
  const nextSeq = body.seq ?? seq;
  const progressed = events.length > 0 && nextSeq > seq;
  seq = Math.max(seq, nextSeq);
  return progressed ? "more" : "done";
}

async function pullSyncPage(): Promise<"more" | "done"> {
  const res = await fetch(`${HUB_HTTP_URL}/events?after=${String(seq)}`);
  if (!res.ok) return "done";
  return applySyncBatch((await res.json()) as { events?: Ev[]; seq?: number; hub?: string });
}

function syncHub(): Promise<void> {
  syncing ??= (async () => {
    try {
      for (let i = 0; i < 200; i += 1) {
        if ((await pullSyncPage()) === "done") return;
      }
    } catch {
      // Hub unreachable; keep current in-memory state.
    }
  })().finally(() => {
    syncing = null;
  });
  return syncing;
}

function stamp(drafts: Draft[]): Ev[] {
  const at = new Date().toISOString();
  return drafts.map((d): Ev => ({ id: newId(), at, actor: "you", device: "context", ...d }));
}

export function flushOutbox(extra: Ev[] = []): Promise<boolean> {
  let ok = false;
  sending = sending.then(async () => {
    const got = await chrome.storage.local.get<{ outbox?: Ev[] }>("outbox");
    const queue = [...(got.outbox ?? []), ...extra].slice(-MAX_OUTBOX);
    if (!queue.length) {
      ok = true;
      return;
    }
    try {
      const res = await fetch(`${HUB_HTTP_URL}/events`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ events: queue }),
      });
      if (!res.ok) throw new Error(String(res.status));
      await chrome.storage.local.set({ outbox: [] });
      ok = true;
    } catch {
      await chrome.storage.local.set({ outbox: queue });
    }
  });
  return sending.then(() => ok);
}

function appendDrafts(drafts: Draft[]): Promise<boolean> {
  const events = stamp(drafts);
  model.applyAll(events);
  return flushOutbox(events);
}

function postPreview(url: string, title: string, said: unknown): void {
  if (!isRecord(said) || (typeof said.description !== "string" && typeof said.image !== "string")) return;
  void fetch(`${HUB_HTTP_URL}/preview`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url, title, description: said.description, image: said.image }),
  }).catch(() => undefined);
}

export async function keepPage(
  kind: "scrolling" | "stash",
  url: string,
  title: string,
  said: unknown,
): Promise<boolean> {
  postPreview(url, title, said);
  await syncHub();
  const daily = kind === "scrolling";
  const existing = threadByName(kind);
  if (existing) {
    const today = dayOf(Date.now());
    const dup = model
      .members(existing.id)
      .some((e) => e.text.includes(url) && (!daily || dayOf(Date.parse(e.createdAt)) === today));
    if (dup) return true;
  }
  const threadId = existing?.id ?? newId();
  const entryId = newId();
  const drafts: Draft[] = [
    ...(existing ? [] : [{ type: "create" as const, data: { entry: threadId, text: kind } }]),
    { type: "create", data: { entry: entryId, text: `[${linkText(title)}](${url})` } },
    { type: "file", data: { entry: entryId, thread: threadId } },
  ];
  return appendDrafts(drafts);
}

function bytesToDataUrl(buf: ArrayBuffer, mime: string): string {
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${mime || "application/octet-stream"};base64,${btoa(bin)}`;
}

function pictureOf(name: string): Promise<string | undefined> {
  let p = pictures.get(name);
  if (!p) {
    p = (async () => {
      const res = await fetch(`${HUB_HTTP_URL}/assets/${encodeURIComponent(name)}`);
      if (!res.ok) return undefined;
      const buf = await res.arrayBuffer();
      return buf.byteLength > 0 && buf.byteLength <= MAX_IMAGE
        ? bytesToDataUrl(buf, res.headers.get("content-type") ?? "image/png")
        : undefined;
    })().catch(() => undefined);
    pictures.set(name, p);
  }
  return p;
}

function previewOf(url: string): Promise<Preview> {
  let p = previews.get(url);
  if (!p) {
    p = (async () => {
      const res = await fetch(`${HUB_HTTP_URL}/preview?url=${encodeURIComponent(url)}`);
      if (!res.ok) return {};
      const v: unknown = await res.json();
      if (!isRecord(v)) return {};
      const [img, ico] = [str(v, "image"), str(v, "icon")];
      const [image, icon] = await Promise.all([img ? pictureOf(img) : undefined, ico ? pictureOf(ico) : undefined]);
      const [title, description, site] = [str(v, "title"), str(v, "description"), str(v, "site")];
      return {
        ...(title ? { title } : {}),
        ...(description ? { description } : {}),
        ...(site ? { site } : {}),
        ...(image ? { image } : {}),
        ...(icon ? { icon } : {}),
      };
    })().catch(() => ({}));
    previews.set(url, p);
  }
  return p;
}

async function carded(e: Entry, list: Entry | undefined): Promise<Record<string, unknown>> {
  const url = firstLink(e.text);
  const { description, ...p } = url ? await previewOf(url) : {};
  return {
    ...p,
    id: e.id,
    words: pieces(e.text),
    url,
    ...(list ? { from: titleOf(list) } : {}),
    ...(description && !ownWords(e.text) ? { description } : {}),
  };
}

const asking = (among: Entry[], last?: [Id, Id]): Asking => ({
  among,
  going: sitting ?? undefined,
  last,
  shown: offered,
  rand: Math.random,
});

export async function flushSitting(): Promise<void> {
  await loadSession();
  const s = sitting;
  sitting = null;
  void chrome.storage.session.remove("sitting");
  if (!s?.picks.length) return;
  await syncHub();
  const root = threadByName("reading");
  if (root) await appendDrafts([{ type: "compare", data: { thread: root.id, items: s.items, picks: s.picks } }]);
}

async function recordPick(won: Id, lost: Id): Promise<boolean> {
  const s = (sitting ??= { items: [], picks: [] });
  const at = (id: Id): number => {
    const i = s.items.indexOf(id);
    return i >= 0 ? i : s.items.push(id) - 1;
  };
  s.picks.push(at(won), at(lost));
  if (s.picks.length / 2 >= FLUSH_EVERY) await flushSitting();
  else void chrome.storage.session.set({ sitting: s });
  return true;
}

function topPage(root: Entry, among: Entry[], rawPage: unknown): unknown {
  const all = ranked(model, root.id, asking(among));
  const pages = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
  const at = Math.min(Math.max(0, typeof rawPage === "number" ? rawPage : 0), pages - 1);
  const items = all
    .slice(at * PAGE_SIZE, at * PAGE_SIZE + PAGE_SIZE)
    .map((x) => ({ words: pieces(x.entry.text.split("\n")[0] ?? "") }));
  return { items, page: at, pages, first: at * PAGE_SIZE + 1, list: titleOf(root) };
}

async function nextCardPair(
  root: Entry,
  among: Entry[],
  inMap: Map<Id, Entry>,
  last: [Id, Id] | undefined,
): Promise<unknown> {
  const pair = nextPair(model, root.id, asking(among, last));
  if (!pair) return null;
  offered.push([pair[0].id, pair[1].id]);
  if (offered.length > OFFERED_CAP) offered.shift();
  void chrome.storage.session.set({ offered });
  const [a, b] = await Promise.all([carded(pair[0], inMap.get(pair[0].id)), carded(pair[1], inMap.get(pair[1].id))]);
  return { a, b };
}

export async function handleRankMsg(msg: Record<string, unknown>): Promise<unknown> {
  await loadSession();
  if (msg.type === "sitting over") {
    await flushSitting();
    return true;
  }
  if (msg.type === "pick" && typeof msg.won === "string" && typeof msg.lost === "string") {
    return recordPick(msg.won, msg.lost);
  }
  await syncHub();
  const root = threadByName("reading");
  if (!root) return null;
  const { among, inMap } = readingPool(root);
  if (msg.type === "top?") return topPage(root, among, msg.page);
  if (msg.type === "pair?") return nextCardPair(root, among, inMap, isPair(msg.last) ? msg.last : undefined);
  return null;
}
