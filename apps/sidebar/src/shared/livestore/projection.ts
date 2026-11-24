// The projection as SQL (docs/livestore.md, stage 2): the tables, and what each fact does to them
// (entries.ts), run by whatever SQLite there is: LiveStore in the renderer, node:sqlite in Node
// (local.ts). The Model reads its entries from here, a fact's worth at a time.
import type { Attachment, Ev, Id, Outcome, Stance } from "../events";
import type { Entry } from "../model";

export type Bind = Record<string, string | number | null>;

export interface Projection {
  /** Take a fact into the tables (nothing to do where LiveStore already has: the renderer). */
  put(e: Ev): void;
  /** The rows a query gives (unknown until looked at). */
  rows(sql: string, bind: Bind): readonly unknown[];
}

/** Facts that change one entry: their `entry`. */
const ONE = new Set(["create", "edit", "title", "open", "resolve", "cross", "delete", "restore", "feel"]);

/** The entries a fact can change (an entry, or a thread whose members or name it changes). */
export function touched(e: Ev): Id[] {
  const d = e.data as { entry?: Id; thread?: Id | null };
  if (ONE.has(e.type) && d.entry) return [d.entry];
  if ((e.type === "file" || e.type === "unfile") && d.entry && d.thread) return [d.entry, d.thread];
  if (e.type === "buffer" && d.thread) return [d.thread];
  return [];
}

type Row = Record<string, unknown>;
const isRow = (v: unknown): v is Row => typeof v === "object" && v !== null;
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const num = (v: unknown): number | undefined => (typeof v === "number" ? v : undefined);

function attachmentsOf(v: unknown): Attachment[] {
  try {
    const got: unknown = JSON.parse(str(v));
    return Array.isArray(got) ? (got as Attachment[]) : [];
  } catch {
    return [];
  }
}

/** Its stance, as feel.ts keeps it: as first felt, and the latest reading if one was said. */
function stanceOf(r: Row): Pick<Entry, "stance"> {
  const felt = num(r.felt) as Stance | undefined;
  if (felt === undefined && r.readSaid !== 1) return {};
  const read = r.readSaid === 1 ? { read: (num(r.read) as Stance | undefined) ?? null } : {};
  return { stance: { ...(felt ? { felt } : {}), ...read } };
}

/** What an entry has only sometimes. */
const optionals = (r: Row): Partial<Entry> => ({
  ...(typeof r.title === "string" ? { title: r.title } : {}),
  ...(typeof r.outcome === "string" ? { outcome: r.outcome as Outcome } : {}),
  ...(r.deleted === 1 ? { deleted: true } : {}),
  ...(r.crossed === 1 ? { crossed: true as const } : {}),
  ...stanceOf(r),
});

/** An entry as the Model has it, from its row (its filings and members said after). */
function entryOf(r: Row): Entry {
  return {
    id: str(r.id),
    text: str(r.text),
    attachments: attachmentsOf(r.attachments),
    createdAt: str(r.createdAt),
    createdBy: str(r.createdBy),
    versions: num(r.versions) ?? 1,
    filings: new Map(),
    members: new Set(),
    state: r.state === "open" || r.state === "resolved" ? r.state : "none",
    activeAt: str(r.activeAt),
    ...optionals(r),
  };
}

/** `$i0, $i1, …` for these ids, and what they stand for. */
function idList(ids: readonly Id[]): { list: string; bind: Bind } {
  return {
    list: ids.map((_, i) => `$i${String(i)}`).join(", "),
    bind: Object.fromEntries(ids.map((id, i) => [`i${String(i)}`, id])),
  };
}

/** Each entry's filings, and each thread's members, for those in `out`. */
function fileInto(p: Projection, out: Map<Id, Entry>, ids?: readonly Id[]): void {
  const { list, bind } = idList(ids ?? []);
  const near = ids ? ` where entry in (${list}) or thread in (${list})` : "";
  for (const f of p.rows(`select entry, thread, at, day from filings${near} order by rowid`, bind)) {
    if (!isRow(f)) continue;
    const [entry, thread] = [str(f.entry), str(f.thread)];
    const day = typeof f.day === "string" ? { day: f.day } : {};
    out.get(entry)?.filings.set(thread, { thread, at: str(f.at), ...day });
    out.get(thread)?.members.add(entry);
  }
}

/** Entries from the tables: these (all, with none named), with their filings and members, in the
 *  order they were made (rowid: a rebase takes rows out and puts them back in its order). */
export function loadEntries(p: Projection, ids?: readonly Id[]): Map<Id, Entry> {
  const { list, bind } = idList(ids ?? []);
  const out = new Map<Id, Entry>();
  for (const r of p.rows(`select * from entries${ids ? ` where id in (${list})` : ""} order by rowid`, bind))
    if (isRow(r)) out.set(str(r.id), entryOf(r));
  fileInto(p, out, ids);
  return out;
}
