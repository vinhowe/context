// The old log into vocabulary 2, once (docs/vocabulary.md): in the old order, so it adds up to what
// the old projection showed; dead facts dropped, old forms reshaped, looks moved out. Every fact
// that comes out is checked against its type's schema; nothing is invented but a stance said with
// a filing, which becomes a fact of its own.
import type { Ev } from "../shared/events";
import { checkFact } from "../shared/livestore/facts";

/** A fact of vocabulary 2: the old envelope less `v`. */
type Fact = Omit<Ev, "v">;

export interface Translation {
  log: Fact[];
  looks: Fact[];
  /** For each old type, what became of its facts: "kept", "reshaped", "moved", or why dropped. */
  report: Record<string, Record<string, number>>;
}

const DEAD = new Set([
  "track",
  "wait",
  "canvas",
  "take",
  "mute",
  "cohere",
  "intend",
  "break",
  "unbreak",
  "estimate",
  "start",
  "stop",
]);
const HABITS = new Set(["habit", "stand", "withdraw", "close"]);
const FOCUS = new Set(["focus", "unfocus"]);

type Old = Record<string, unknown> & { id: string; type: string; at: string; device: string };

const isOld = (v: unknown): v is Old =>
  typeof v === "object" &&
  v !== null &&
  ["id", "type", "at", "device"].every((k) => typeof (v as Record<string, unknown>)[k] === "string");

/** The old order: time, then device, then as made (a stable sort keeps that). */
function inOldOrder(evs: Old[]): Old[] {
  return evs
    .map((e, i) => ({ e, i }))
    .sort((a, b) => {
      if (a.e.at !== b.e.at) return a.e.at < b.e.at ? -1 : 1;
      if (a.e.device !== b.e.device) return a.e.device < b.e.device ? -1 : 1;
      return a.i - b.i;
    })
    .map((x) => x.e);
}

const record = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null ? { ...v } : {});

/** Why an old fact goes, or null if it stays (as itself or reshaped). */
function droppedFor(e: Old, data: Record<string, unknown>): string | null {
  if (DEAD.has(e.type)) return "dropped: read by nothing";
  if (HABITS.has(e.type)) return "dropped: habits";
  if (FOCUS.has(e.type)) return "dropped: focus";
  if (e.type === "commit" && data.habit === true) return "dropped: a habit taken on";
  if (e.type === "commit" && typeof data.app === "string") return "dropped: an old break";
  return null;
}

class Translator {
  readonly out: Translation = { log: [], looks: [], report: {} };
  private readonly entries = new Set<string>();
  private readonly filed = new Set<string>();

  private tally(type: string, what: string): void {
    const t = (this.out.report[type] ??= {});
    t[what] = (t[what] ?? 0) + 1;
  }

  /** A fact out, checked; one that doesn't check is dropped and counted. */
  private emit(from: string, f: Fact, what: string): void {
    if (!checkFact({ ...f, v: 1 })) return this.tally(from, "dropped: doesn't check");
    this.out.log.push(f);
    this.tally(from, what);
  }

  take(e: Old): void {
    const data = record(e.data);
    const base = { id: e.id, at: e.at, actor: typeof e.actor === "string" ? e.actor : "you", device: e.device };
    if (e.type === "look") {
      this.out.looks.push({ ...base, type: "look", data });
      return this.tally("look", "moved");
    }
    const dropped = droppedFor(e, data);
    if (dropped) return this.tally(e.type, dropped);
    this.reshape(e, data, base);
  }

  private reshape(e: Old, data: Record<string, unknown>, base: Omit<Fact, "type" | "data">): void {
    const f = (type: string, d: Record<string, unknown>) => ({ ...base, type, data: d }) as Fact;
    switch (e.type) {
      case "restance":
        return this.emit("restance", f("feel", { entry: data.entry, stance: data.stance }), "reshaped");
      case "open":
        if (data.on === undefined) break;
        return this.emit("open", f("open", { entry: data.entry }), "reshaped");
      case "create":
        if (typeof data.entry === "string") this.entries.add(data.entry);
        break;
      case "unfile":
        this.filed.delete(`${String(data.entry)} ${String(data.thread)}`);
        break;
      case "file":
        return this.file(data, base);
    }
    this.emit(e.type, f(e.type, data), "kept");
  }

  /** A filing; a stance said with it (earlier logs) its own `feel`, where the filing was new. */
  private file(data: Record<string, unknown>, base: Omit<Fact, "type" | "data">): void {
    const { stance, ...rest } = data;
    const key = `${String(data.entry)} ${String(data.thread)}`;
    const fresh = !this.filed.has(key) && this.entries.has(String(data.entry)) && data.entry !== data.thread;
    this.filed.add(key);
    this.emit("file", { ...base, type: "file", data: rest }, stance === undefined ? "kept" : "reshaped");
    if (stance !== undefined && fresh)
      this.emit(
        "file",
        { ...base, id: `${base.id}-f`, type: "feel", data: { entry: data.entry, stance } } as Fact,
        "+ feel",
      );
  }
}

export function translate(old: readonly unknown[]): Translation {
  const t = new Translator();
  for (const e of inOldOrder(old.filter(isOld))) t.take(e);
  const unreadable = old.length - old.filter(isOld).length;
  if (unreadable) t.out.report["(unreadable)"] = { dropped: unreadable };
  return t.out;
}
