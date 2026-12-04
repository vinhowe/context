// Direct HTTP hub client for Context's MV3 service worker: incrementally replays events into a
// tiny in-memory projection (no LiveStore, SQLite, Svelte, or side panel) to power Stash/Scrolling
// writes and the off-ramp's TrueSkill reading-list comparisons.
import type { Draft, Ev, Id } from "$shared/events";
import { newId } from "$shared/ids";
import { dayOf } from "$shared/plan";
import { nextPair, ranked, Rankings, type Asking } from "$shared/ranking";
import { HUB_HTTP_URL } from "./config";
import { firstLink, ownWords, pieces } from "./words";

interface LightEntry {
  id: Id;
  text: string;
  title?: string | undefined;
  createdAt: string;
  deleted: boolean;
  opened: boolean;
  crossed: boolean;
  members: Set<Id>;
}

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
const titleOf = (e: LightEntry): string => (e.title ?? e.text.split("\n")[0] ?? "").trim();
const isThread = (e: LightEntry): boolean => e.opened || e.members.size > 0;
const linkMd = (title: string, url: string): string => `[${title.replace(/([[\]\\])/g, "\\$1")}](${url})`;
const isPair = (v: unknown): v is [Id, Id] =>
  Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === "string");

class HubProjection {
  readonly entries = new Map<Id, LightEntry>();
  readonly priv = new Set<Id>();
  readonly sittings = new Map<Id, { items: string; picks: string }[]>();
  readonly rankings = new Rankings((t) => this.sittings.get(t) ?? []);
  seq = 0;
  hubId: string | null = null;

  private readonly appliers: Partial<{ [K in Ev["type"]]: (ev: Extract<Ev, { type: K }>) => void }> = {
    create: (ev) => {
      this.entries.set(ev.data.entry, {
        id: ev.data.entry,
        text: ev.data.text,
        createdAt: ev.at,
        deleted: false,
        opened: false,
        crossed: false,
        members: new Set(),
      });
    },
    edit: (ev) => {
      const e = this.entries.get(ev.data.entry);
      if (e) e.text = ev.data.text;
    },
    title: (ev) => {
      const e = this.entries.get(ev.data.entry);
      if (e) e.title = ev.data.title ?? undefined;
    },
    open: (ev) => {
      const e = this.entries.get(ev.data.entry);
      if (e) e.opened = true;
    },
    file: (ev) => {
      this.entries.get(ev.data.thread)?.members.add(ev.data.entry);
    },
    unfile: (ev) => {
      this.entries.get(ev.data.thread)?.members.delete(ev.data.entry);
    },
    cross: (ev) => {
      const e = this.entries.get(ev.data.entry);
      if (e) e.crossed = ev.data.on;
    },
    delete: (ev) => {
      const e = this.entries.get(ev.data.entry);
      if (e) e.deleted = true;
    },
    restore: (ev) => {
      const e = this.entries.get(ev.data.entry);
      if (e) e.deleted = false;
    },
    private: (ev) => {
      if (ev.data.on) this.priv.add(ev.data.thread);
      else this.priv.delete(ev.data.thread);
    },
    compare: (ev) => {
      const list = this.sittings.get(ev.data.thread) ?? [];
      list.push({ items: JSON.stringify(ev.data.items), picks: JSON.stringify(ev.data.picks) });
      this.sittings.set(ev.data.thread, list);
      this.rankings.stale();
    },
  };

  reset(hubId: string | null): void {
    this.entries.clear();
    this.priv.clear();
    this.sittings.clear();
    this.rankings.stale();
    this.seq = 0;
    this.hubId = hubId;
  }

  members(id: Id): LightEntry[] {
    const t = this.entries.get(id);
    if (!t || t.deleted) return [];
    const out: LightEntry[] = [];
    for (const mid of t.members) {
      const m = this.entries.get(mid);
      if (m && !m.deleted) out.push(m);
    }
    return out;
  }

  apply(ev: Ev): void {
    const fn = this.appliers[ev.type] as ((e: Ev) => void) | undefined;
    fn?.(ev);
  }

  threadByName(name: string): LightEntry | undefined {
    const key = name.trim().toLowerCase();
    let best: LightEntry | undefined;
    for (const e of this.entries.values()) {
      if (e.deleted || !isThread(e) || titleOf(e).toLowerCase() !== key) continue;
      if (!best || e.createdAt > best.createdAt) best = e;
    }
    return best;
  }

  readingPool(root: LightEntry): { among: LightEntry[]; inMap: Map<Id, LightEntry> } {
    const among = new Set<LightEntry>();
    const inMap = new Map<Id, LightEntry>();
    const seen = new Set<Id>();
    const walk = (t: LightEntry): void => {
      if (seen.has(t.id) || this.priv.has(t.id)) return;
      seen.add(t.id);
      for (const e of this.members(t.id)) {
        if (isThread(e)) walk(e);
        else if (!this.priv.has(e.id) && !among.has(e)) {
          among.add(e);
          inMap.set(e.id, t);
        }
      }
    };
    walk(root);
    return { among: [...among], inMap };
  }
}

const state = new HubProjection();
let syncing: Promise<void> | null = null;
let sending: Promise<void> = Promise.resolve();
let sitting: { items: Id[]; picks: number[] } | null = null;
const offered: [Id, Id][] = [];
const previews = new Map<string, Promise<Preview>>();
const pictures = new Map<string, Promise<string | undefined>>();

async function loadSession(): Promise<void> {
  if (offered.length > 0 || sitting !== null) return;
  const got: Record<string, unknown> = await chrome.storage.session.get(["offered", "sitting"]).catch(() => ({}));
  if (Array.isArray(got.offered)) offered.push(...got.offered.filter(isPair).slice(-OFFERED_CAP));
  if (isRecord(got.sitting) && Array.isArray(got.sitting.items) && Array.isArray(got.sitting.picks)) {
    sitting = { items: got.sitting.items as Id[], picks: got.sitting.picks as number[] };
  }
}

function shouldResetHub(hub: string | null): boolean {
  return Boolean(hub && state.hubId && hub !== state.hubId);
}

function applySyncBatch(body: { events?: Ev[]; seq?: number; hub?: string }): "more" | "done" {
  const hub = body.hub ?? null;
  if (shouldResetHub(hub)) {
    state.reset(hub);
    return "more";
  }
  state.hubId ??= hub;
  const events = body.events ?? [];
  for (const ev of events) state.apply(ev);
  const nextSeq = body.seq ?? state.seq;
  const progressed = events.length > 0 && nextSeq > state.seq;
  state.seq = Math.max(state.seq, nextSeq);
  return progressed ? "more" : "done";
}

async function pullSyncPage(): Promise<"more" | "done"> {
  const res = await fetch(`${HUB_HTTP_URL}/events?after=${String(state.seq)}`);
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
  for (const ev of events) state.apply(ev);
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
  const existing = state.threadByName(kind);
  if (existing) {
    const today = dayOf(Date.now());
    const dup = state
      .members(existing.id)
      .some((e) => e.text.includes(url) && (!daily || dayOf(Date.parse(e.createdAt)) === today));
    if (dup) return true;
  }
  const threadId = existing?.id ?? newId();
  const entryId = newId();
  const drafts: Draft[] = [
    ...(existing ? [] : [{ type: "create" as const, data: { entry: threadId, text: kind } }]),
    { type: "create", data: { entry: entryId, text: linkMd(title, url) } },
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

async function carded(e: LightEntry, list: LightEntry | undefined): Promise<Record<string, unknown>> {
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

const asking = (among: LightEntry[], last?: [Id, Id]): Asking<LightEntry> => ({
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
  const root = state.threadByName("reading");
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

function topPage(root: LightEntry, among: LightEntry[], rawPage: unknown): unknown {
  const all = ranked(state, root.id, asking(among));
  const pages = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
  const at = Math.min(Math.max(0, typeof rawPage === "number" ? rawPage : 0), pages - 1);
  const items = all
    .slice(at * PAGE_SIZE, at * PAGE_SIZE + PAGE_SIZE)
    .map((x) => ({ words: pieces(x.entry.text.split("\n")[0] ?? "") }));
  return { items, page: at, pages, first: at * PAGE_SIZE + 1, list: titleOf(root) };
}

async function nextCardPair(
  root: LightEntry,
  among: LightEntry[],
  inMap: Map<Id, LightEntry>,
  last: [Id, Id] | undefined,
): Promise<unknown> {
  const pair = nextPair(state, root.id, asking(among, last));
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
  const root = state.threadByName("reading");
  if (!root) return null;
  const { among, inMap } = state.readingPool(root);
  if (msg.type === "top?") return topPage(root, among, msg.page);
  if (msg.type === "pair?") return nextCardPair(root, among, inMap, isPair(msg.last) ? msg.last : undefined);
  return null;
}
