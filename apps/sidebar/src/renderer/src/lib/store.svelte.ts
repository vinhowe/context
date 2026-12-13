// The renderer's store: an append-only event log kept in IndexedDB (or memory in tests), synced
// directly with the hub over WebSocket (synclog.ts), and projected directly into `Model`. Sibling
// windows (pop-outs, writing window) hear local appends immediately over BroadcastChannel.
// `rev` is the single reactive signal: anything derived from the model reads it so it recomputes
// when facts arrive.
import { sidebar } from "$lib/ipc";
import { newId } from "$shared/ids";
import type { StoreOptions, SyncStatus } from "$shared/ipc";
import { Model, type Draft, type Ev } from "$shared/model";
import { memoryStorage, SyncLog } from "$shared/synclog";
import { idbStorage } from "./idblog";
import { track } from "./track";

interface PeerMessage {
  t: "append";
  evs: Ev[];
}

function isPeerAppend(v: unknown): v is PeerMessage {
  if (typeof v !== "object" || v === null) return false;
  const r = v as Record<string, unknown>;
  return r.t === "append" && Array.isArray(r.evs);
}

class Store {
  private empty = new Model();
  private log: SyncLog | null = null;
  private options: StoreOptions | null = null;
  private channel: BroadcastChannel | null = null;
  /** Facts made before the store was open, committed once it is. */
  private early: Ev[] = [];
  private readonly listeners: (() => void)[] = [];
  rev = $state(0);
  ready = $state(false);
  caughtUp = $state(false);
  sync = $state<SyncStatus>({ state: "off", pending: 0 });

  /** This device: what its facts say they came from. */
  get device(): string {
    return this.options?.device ?? "";
  }

  /** Always read it through the store (never keep it). Reads `this.rev` so any Svelte
   *  `$derived`/`$effect` touching `store.model` automatically reacts to new facts. */
  get model(): Model {
    track(this.rev);
    return this.log?.model ?? this.empty;
  }

  private loading: Promise<void> | null = null;

  /** Once per page, however many parts of it ask (each writing tab does). */
  init(): Promise<void> {
    return (this.loading ??= this.load());
  }

  private async load(): Promise<void> {
    const o = await sidebar.storeOptions();
    this.options = o;
    const isMemory = o.storage === "memory";
    const log = new SyncLog({
      device: o.device,
      hub: o.hub,
      storage: isMemory ? memoryStorage() : idbStorage(o.store),
      waitForSync: isMemory && o.hub !== null,
      onChange: () => {
        if (this.ready) this.changed();
      },
      onStatus: (s) => {
        if (this.ready) {
          this.sync = s;
          this.caughtUp = log.isCaughtUp;
        }
      },
    });
    this.log = log;
    await log.open();
    if (!isMemory && typeof BroadcastChannel !== "undefined") this.watchPeers(o.store, log);
    window.addEventListener("online", () => log.reconnectNow());
    if (this.early.length) this.commit(this.early.splice(0));
    this.sync = log.status;
    this.caughtUp = log.isCaughtUp;
    this.ready = true;
    this.changed();
  }

  private watchPeers(storeName: string, log: SyncLog): void {
    const ch = new BroadcastChannel(`sidebar-sync-${storeName}`);
    ch.addEventListener("message", (ev) => {
      if (isPeerAppend(ev.data)) log.append(ev.data.evs, { fromPeer: true });
    });
    this.channel = ch;
  }

  private changed(): void {
    this.rev++;
    for (const l of this.listeners) l();
  }

  /** Each time facts arrive or change (remind.ts). */
  onFacts(fn: () => void): () => void {
    this.listeners.push(fn);
    return () => {
      const idx = this.listeners.indexOf(fn);
      if (idx >= 0) this.listeners.splice(idx, 1);
    };
  }

  /** New facts: stamped, applied to `Model` at once (no frame flash), persisted, broadcast to
   *  sibling windows, and pushed to the hub when reachable. */
  append(drafts: Draft[]): string[] {
    const at = new Date().toISOString();
    const device = this.options?.device ?? "";
    const evs = drafts.map((d): Ev => ({ id: newId(), at, actor: "you", device, ...d }));
    if (!this.log) this.early.push(...evs);
    else this.commit(evs);
    return evs.map((e) => e.id);
  }

  private commit(evs: Ev[]): void {
    this.log?.append(evs);
    this.channel?.postMessage({ t: "append", evs } satisfies PeerMessage);
  }
}

export const store = new Store();
