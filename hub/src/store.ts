// The hub's two stores: events (append-only JSONL, numbered in arrival order) and assets
// (content-addressed files).
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isEvent, type HubEvent } from "./protocol.js";

export class EventStore {
  readonly events: HubEvent[] = [];
  private readonly ids = new Set<string>();
  private readonly file: string;

  constructor(dir: string, say: (line: string) => void) {
    mkdirSync(dir, { recursive: true });
    this.file = join(dir, "events.jsonl");
    const bad = this.load();
    if (bad) say(`skipped ${bad} unreadable line(s)`);
    say(`${this.events.length} events in ${this.file}`);
  }

  /** The sequence number of the newest event (0 when empty). */
  get seq(): number {
    return this.events.length;
  }

  private load(): number {
    if (!existsSync(this.file)) return 0;
    let bad = 0;
    for (const line of readFileSync(this.file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const e: unknown = JSON.parse(line);
        if (isEvent(e) && !this.ids.has(e.id)) this.keep([e]);
      } catch {
        bad++; // a torn last line from a crash mid-write
      }
    }
    return bad;
  }

  private keep(evs: HubEvent[]): void {
    for (const e of evs) this.ids.add(e.id);
    this.events.push(...evs);
  }

  /** Store what's new. Returns the new events, and the ids taken (new or already held). */
  accept(incoming: unknown[]): { fresh: HubEvent[]; ids: string[] } {
    const valid = incoming.filter(isEvent);
    const fresh: HubEvent[] = [];
    const inBatch = new Set<string>();
    for (const e of valid) {
      if (this.ids.has(e.id) || inBatch.has(e.id)) continue;
      inBatch.add(e.id);
      fresh.push(e);
    }
    if (fresh.length) {
      appendFileSync(this.file, fresh.map((e) => JSON.stringify(e)).join("\n") + "\n", "utf8");
      this.keep(fresh);
    }
    return { fresh, ids: valid.map((e) => e.id) };
  }

  /** Everything after `seq`, in batches of at most `chunk`, each tagged with its last seq. */
  *after(seq: number, chunk: number): Generator<{ events: HubEvent[]; seq: number }> {
    for (let i = Math.max(0, Math.min(seq, this.seq)); i < this.seq; i += chunk) {
      const events = this.events.slice(i, i + chunk);
      yield { events, seq: i + events.length };
    }
  }
}

export class AssetStore {
  constructor(readonly dir: string) {
    mkdirSync(dir, { recursive: true });
  }

  path(name: string): string {
    return join(this.dir, name);
  }

  has(name: string): boolean {
    return existsSync(this.path(name));
  }

  /** Keep `bytes` under `name` if they hash to it. False when they don't. */
  put(name: string, bytes: Buffer): boolean {
    if (createHash("sha256").update(bytes).digest("hex") !== name.split(".")[0]) return false;
    if (!this.has(name)) {
      writeFileSync(`${this.path(name)}.tmp`, bytes);
      renameSync(`${this.path(name)}.tmp`, this.path(name));
    }
    return true;
  }
}
