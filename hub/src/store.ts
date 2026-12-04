// The hub's two stores: events (SQLite, numbered in arrival order: an event's seq is its rowid) and
// assets (content-addressed files).
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isEvent, type HubEvent } from "./protocol.ts";
import { DatabaseSync, type Db } from "./sqlite.ts";

const SCHEMA = `
create table if not exists meta (key text primary key, value text not null);
create table if not exists events (seq integer primary key, id text not null unique, body text not null);
`;

export class EventStore {
  readonly hub: string;
  private readonly db: Db;
  private head = 0;

  constructor(dir: string, say: (line: string) => void) {
    mkdirSync(dir, { recursive: true });
    this.db = new DatabaseSync(join(dir, "hub.db"));
    this.db.exec("pragma journal_mode = wal;" + SCHEMA);
    this.hub = this.name();
    const top = this.db.prepare("select max(seq) as seq from events").get();
    this.head = typeof top?.seq === "number" ? top.seq : 0;
    say(`${String(this.head)} events in ${join(dir, "hub.db")}`);
  }

  /** This log's name, made when it was made: another means the log was started again. */
  private name(): string {
    const got = this.db.prepare("select value from meta where key = 'hub'").get();
    if (typeof got?.value === "string") return got.value;
    const hub = randomUUID();
    this.db.prepare("insert into meta (key, value) values ('hub', ?)").run(hub);
    return hub;
  }

  /** The sequence number of the newest event (0 when empty). */
  get seq(): number {
    return this.head;
  }

  close(): void {
    this.db.close();
  }

  private has(id: string): boolean {
    return !!this.db.prepare("select 1 from events where id = ?").get(id);
  }

  /** Keep these (new, checked), in one transaction, in order. */
  private keep(evs: HubEvent[]): void {
    const put = this.db.prepare("insert into events (seq, id, body) values (?, ?, ?)");
    this.db.exec("begin");
    try {
      for (const e of evs) put.run(++this.head, e.id, JSON.stringify(e));
      this.db.exec("commit");
    } catch (err) {
      this.db.exec("rollback");
      const top = this.db.prepare("select max(seq) as seq from events").get();
      this.head = typeof top?.seq === "number" ? top.seq : 0;
      throw err;
    }
  }

  /** Store what's new. Returns the new events, and the ids taken (new or already held). */
  accept(incoming: unknown[]): { fresh: HubEvent[]; ids: string[] } {
    const valid = incoming.filter(isEvent);
    const seen = new Set<string>();
    const fresh = valid.filter((e) => !seen.has(e.id) && !this.has(e.id) && seen.add(e.id));
    if (fresh.length) this.keep(fresh);
    return { fresh, ids: valid.map((e) => e.id) };
  }

  /** Store a batch that follows `after`, whole, or nothing: `behind` when the log is past
   *  `after`; refused when an event isn't one or is held already (it would take a place the
   *  device didn't count on). */
  acceptAfter(after: number, incoming: unknown[]): { fresh: HubEvent[] } | { behind: number } | { refused: string } {
    if (after !== this.head) return { behind: this.head };
    const ids = new Set<string>();
    for (const e of incoming) {
      if (!isEvent(e)) return { refused: "not an event" };
      if (ids.has(e.id) || this.has(e.id)) return { refused: `already held: ${e.id}` };
      ids.add(e.id);
    }
    return this.accept(incoming);
  }

  /** Everything after `seq`, in batches of at most `chunk`, each tagged with its last seq. */
  *after(seq: number, chunk: number): Generator<{ events: HubEvent[]; seq: number }> {
    const page = this.db.prepare("select seq, body from events where seq > ? order by seq limit ?");
    let from = Math.max(0, seq);
    for (;;) {
      const rows = page.all(from, chunk);
      const last = rows.at(-1)?.seq;
      if (typeof last !== "number") return;
      yield {
        events: rows.flatMap((r) => (typeof r.body === "string" ? [JSON.parse(r.body) as HubEvent] : [])),
        seq: last,
      };
      from = last;
    }
  }

  /** What a device asking from `seq` is sent: at least one batch, empty when it has everything,
   *  so it always hears which log this is. `head`: how far the log went when it began. */
  *catchUp(seq: number, chunk: number): Generator<{ events: HubEvent[]; seq: number; hub: string; head: number }> {
    let any = false;
    const head = this.head;
    for (const batch of this.after(seq, chunk)) {
      any = true;
      yield { ...batch, hub: this.hub, head };
    }
    if (!any) yield { events: [], seq: this.head, hub: this.hub, head };
  }
}

export class AssetStore {
  readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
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
      const tmp = `${this.path(name)}.${String(process.pid)}.${randomUUID()}.tmp`;
      try {
        writeFileSync(tmp, bytes);
        renameSync(tmp, this.path(name));
      } catch (err) {
        rmSync(tmp, { force: true });
        throw err;
      }
    }
    return true;
  }
}
