// The renderer's store (docs/livestore.md): LiveStore holds the log, here in the page, kept in its
// storage and synced with the hub, and keeps the projection's tables as facts come (in the one
// order: the hub's, then this device's own not yet confirmed). The Model reads them; what a fact
// changed it learns from the tables' counters (`changes`), or at once for what's made here. This
// page is the device's one writer. `rev` is the single reactive signal: anything derived from the
// model reads it so it recomputes when facts arrive.
import { Effect, Stream } from "effect";
import { queryDb, Schema, StoreInternalsSymbol } from "@livestore/livestore";
import { newId } from "$shared/ids";
import { Model, type Draft, type Ev } from "$shared/model";
import type { Bind, Projection } from "$shared/livestore/projection";
import { events } from "$shared/livestore/schema";
import type { StoreOptions, SyncStatus } from "$shared/ipc";
import { openStore, rowsOf, type LiveStore } from "./livestore";

const Counts = Schema.Array(Schema.Struct({ t: Schema.String, n: Schema.Number }));
/** How many facts have written each table (ops.ts): a counter moving says that table changed. */
const COUNTS = queryDb({ query: "select t, n from changes", schema: Counts });

class Store {
  private current = new Model({ put: () => undefined, rows: () => [] });
  private live: LiveStore | null = null;
  private options: StoreOptions | null = null;
  /** Each table's counter as last read. */
  private seen = new Map<string, number>();
  /** Facts made before the store was open, committed once it is. */
  private early: Ev[] = [];
  private readonly listeners: (() => void)[] = [];
  rev = $state(0);
  ready = $state(false);
  sync = $state<SyncStatus>({ state: "off", pending: 0 });

  /** This device: what its facts say they came from. */
  get device(): string {
    return this.options?.device ?? "";
  }

  /** Always read it through the store (never keep it). */
  get model(): Model {
    return this.current;
  }

  private loading: Promise<void> | null = null;

  /** Once per page, however many parts of it ask (each writing tab does). */
  init(): Promise<void> {
    return (this.loading ??= this.load());
  }

  private async load(): Promise<void> {
    const o = await window.sidebar.storeOptions();
    const live = await openStore(o);
    this.options = o;
    this.live = live;
    const rows = (query: string, bindValues: Bind) => rowsOf(live.query({ query, bindValues }));
    // (LiveStore keeps the projection's tables as it takes facts: the Model only reads them.)
    const projection: Projection = { put: () => undefined, rows };
    this.current = new Model(projection);
    this.seen = this.counts(live.query(COUNTS));
    if (o.hub) this.watchSync(live, o);
    live.subscribe(COUNTS, (now) => this.watched(now));
    if (this.early.length) this.commit(this.early.splice(0));
    this.ready = true;
    this.rev++;
  }

  private counts(rows: typeof Counts.Type): Map<string, number> {
    return new Map(rows.map((r) => [r.t, r.n]));
  }

  /** The counters now: the tables whose counters moved, read again (facts from elsewhere, or a
   *  rebase that moved this device's own). */
  private watched(rows: typeof Counts.Type): void {
    const now = this.counts(rows);
    const moved = new Set([...now].filter(([t, n]) => this.seen.get(t) !== n).map(([t]) => t));
    this.seen = now;
    if (!moved.size) return;
    this.current.changed(moved);
    this.changed();
  }

  private changed(): void {
    this.rev++;
    for (const l of this.listeners) l();
  }

  /** Each time facts arrive or change (filecommits.ts). */
  onFacts(fn: () => void): void {
    this.listeners.push(fn);
  }

  /** New facts: stamped, committed, and read into the Model at once, so what they change is on
   *  screen in the frame that made them (no frame between, with the old state gone and the new not
   *  come: a flash). LiveStore keeps them in the page's storage before anything else, and pushes
   *  them to the hub when it can. */
  append(drafts: Draft[]): string[] {
    const at = new Date().toISOString();
    const device = this.options?.device ?? "";
    const evs = drafts.map((d): Ev => ({ id: newId(), at, actor: "you", device, ...d }));
    if (!this.live) this.early.push(...evs);
    else this.commit(evs);
    return evs.map((e) => e.id);
  }

  /** Committed, then what they wrote read again (the entries they touched: no more), and the
   *  counters taken as seen, so the watch doesn't read it all again. */
  private commit(evs: Ev[]): void {
    const live = this.live;
    if (!live) return;
    live.commit(...evs.map(({ type, ...carried }) => events[type](carried)));
    this.current.applyAll(evs);
    this.seen = this.counts(live.query(COUNTS));
    this.changed();
  }

  /** How sync stands, for the mode line: whether the hub's in reach, and how many facts its
   *  leader (or this window) holds that the hub hasn't confirmed. (The leader's sync state is LiveStore's own, not
   *  its public API: the version is pinned exactly.) */
  private watchSync(live: LiveStore, o: StoreOptions): void {
    const server = o.server ?? undefined;
    const leader = live[StoreInternalsSymbol].clientSession.leaderThread;
    let online = false;
    let upstream = 0;
    let toLeader = 0;
    const tell = () => {
      const pending = upstream + toLeader;
      this.sync = { state: online ? "online" : "offline", pending, ...(server ? { server } : {}) };
    };
    this.sync = { state: "connecting", pending: 0, ...(server ? { server } : {}) };
    const watch = <A>(changes: Stream.Stream<A>, take: (a: A) => void) =>
      Effect.runFork(
        Stream.runForEach(changes, (a) =>
          Effect.sync(() => {
            take(a);
            tell();
          }),
        ),
      );
    watch(live.networkStatus.changes, (s) => (online = s.isConnected));
    watch(leader.syncState.changes, (s) => (upstream = s.pending.length));
    // (Facts this window made that its leader hasn't taken yet: a moment, but not none.)
    live.subscribeSyncStatus((s) => {
      toLeader = s.pendingCount;
      tell();
    });
  }
}

export const store = new Store();
