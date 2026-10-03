// The append-only event log (JSONL): the only thing worth backing up. Everything else (the
// projection both processes hold, any caches) is rebuilt from it.
//
// The file is in the order events reached this device: its own as they were made, others' as
// they came from the hub. In memory they're in the one order every device agrees on (see
// $shared/timeline), so the file's order never matters.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { hostname } from "node:os";
import { type Draft, type Ev, type Model } from "$shared/model";
import { Timeline } from "$shared/timeline";
import { newId } from "$shared/ids";

export type Origin = "local" | "remote";

export class EventLog {
  readonly timeline = new Timeline();
  readonly file: string;
  readonly assetsDir: string;
  private listeners: ((evs: Ev[], origin: Origin) => void)[] = [];

  constructor(
    readonly dir: string,
    readonly device = hostname().replace(/\.local$/, ""),
  ) {
    mkdirSync(dir, { recursive: true });
    this.file = join(dir, "events.jsonl");
    this.assetsDir = join(dir, "assets");
    mkdirSync(this.assetsDir, { recursive: true });
    this.load();
  }

  get model(): Model {
    return this.timeline.model;
  }

  get events(): Ev[] {
    return this.timeline.events;
  }

  private load(): void {
    if (!existsSync(this.file)) return;
    const evs: Ev[] = [];
    let bad = 0;
    for (const line of readFileSync(this.file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        evs.push(JSON.parse(line) as Ev);
      } catch {
        bad++; // a torn final line from a crash mid-write: skip, never fatal
      }
    }
    this.timeline.add(evs);
    if (bad) console.warn(`[log] skipped ${bad} unreadable line(s)`);
  }

  /** This device's new facts: stamp, persist (one write for the batch), apply, notify. */
  append(drafts: Draft[], actor = "you"): Ev[] {
    if (drafts.length === 0) return [];
    const at = new Date().toISOString();
    const evs = drafts.map((d) => ({ id: newId(), v: 1, at, actor, device: this.device, ...d }) as Ev);
    this.write(evs);
    this.timeline.add(evs);
    for (const l of this.listeners) l(evs, "local");
    return evs;
  }

  /** Facts from elsewhere (other devices, via the hub). Returns the ones that were new here. */
  ingest(evs: Ev[]): Ev[] {
    const fresh = evs.filter((e) => !this.timeline.has(e.id));
    if (!fresh.length) return [];
    this.write(fresh); // on disk before it counts as received
    const { added } = this.timeline.add(fresh);
    for (const l of this.listeners) l(added, "remote");
    return added;
  }

  private write(evs: Ev[]): void {
    appendFileSync(this.file, evs.map((e) => JSON.stringify(e)).join("\n") + "\n", "utf8");
  }

  onChange(fn: (evs: Ev[], origin: Origin) => void): void {
    this.listeners.push(fn);
  }
}
