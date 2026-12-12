// Append-only event log + direct WebSocket sync client speaking hub/src/hub.ts's protocol.
//
// Events apply in one agreed order: the hub's (`confirmed`, in hub seq order), followed by this
// device's unconfirmed writes (`pending`). Normal writes and remote arrivals apply incrementally
// into `Model`; only when a remote event lands ahead of local `pending` events does the log rebase
// by replaying `[...confirmed, ...pending]` into a fresh `Model`.
import { parseHub, type HubFact, type HubSaid } from "./hubsaid";
import type { SyncStatus } from "./ipc";
import { Model, type Ev } from "./model";
import { checkFact } from "./validate";

/** Reconnect interval while the hub is unreachable. */
const RECONNECT_MS = 1000;
/** Delay before flushing peer-broadcasted events (another window already pushed them). */
const PEER_FLUSH_MS = 500;
/** Max events per push frame. */
const MAX_PUSH = 500;

export interface SyncMeta {
  seq: number;
  hubId: string | null;
  pending: readonly Ev[];
}

export interface StoredLog {
  seq: number;
  hubId: string | null;
  confirmed: HubFact[];
  pending: Ev[];
}

export interface LogStorage {
  load(): Promise<StoredLog>;
  saveConfirmed(startSeq: number, added: readonly HubFact[], meta: SyncMeta): Promise<void>;
  savePending(meta: SyncMeta): Promise<void>;
}

/** Pure in-memory storage (tests and headless runs). */
export function memoryStorage(): LogStorage {
  return {
    load: () => Promise.resolve({ seq: 0, hubId: null, confirmed: [], pending: [] }),
    saveConfirmed: () => Promise.resolve(),
    savePending: () => Promise.resolve(),
  };
}

export interface SyncLogOptions {
  device: string;
  hub: string | null;
  storage?: LogStorage;
  /** Wait for initial hub catch-up before `open()` resolves (used for memory storage). */
  waitForSync?: boolean;
  onChange?: () => void;
  onStatus?: (status: SyncStatus) => void;
}

export class SyncLog {
  private readonly device: string;
  private readonly hubUrl: string | null;
  private readonly storage: LogStorage;
  private readonly waitForSync: boolean;
  private readonly onChange?: () => void;
  private readonly onStatus?: (status: SyncStatus) => void;

  private current = new Model();
  private confirmed: HubFact[] = [];
  private readonly confirmedIds = new Set<string>();
  private pending: Ev[] = [];
  private seq = 0;
  private hubId: string | null = null;
  private hubMismatch = false;

  private ws: WebSocket | null = null;
  private online = false;
  private caughtUp = false;
  private catchUpDirty = false;
  private closed = false;
  private readonly inFlightIds = new Set<string>();
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private peerFlushTimer: ReturnType<typeof setTimeout> | undefined;
  private initialDone: (() => void) | null = null;

  constructor(opts: SyncLogOptions) {
    this.device = opts.device;
    this.hubUrl = opts.hub;
    this.storage = opts.storage ?? memoryStorage();
    this.waitForSync = opts.waitForSync ?? false;
    this.onChange = opts.onChange;
    this.onStatus = opts.onStatus;
  }

  get model(): Model {
    return this.current;
  }

  /** True when no hub is configured or the initial catch-up through `head` has completed. */
  get isCaughtUp(): boolean {
    return !this.hubUrl || this.caughtUp;
  }

  get status(): SyncStatus {
    if (!this.hubUrl) return { state: "off", pending: 0 };
    if (this.hubMismatch) return { state: "offline", pending: this.pending.length };
    if (this.online) return { state: "online", pending: this.pending.length };
    const state = this.ws ? "connecting" : "offline";
    return { state, pending: this.pending.length };
  }

  async open(): Promise<void> {
    const saved = await this.storage.load();
    this.seq = saved.seq;
    this.hubId = saved.hubId;
    this.confirmed = saved.confirmed;
    for (const f of this.confirmed) this.confirmedIds.add(f.id);
    this.pending = saved.pending.filter((e) => !this.confirmedIds.has(e.id));
    this.rebuildModel();
    if (!this.hubUrl) {
      this.emitStatus();
      return;
    }
    const synced = this.waitForSync ? new Promise<void>((r) => (this.initialDone = r)) : null;
    this.connect();
    this.emitStatus();
    if (synced) await synced;
  }

  /** Append local facts: applied synchronously to `model`, persisted, and pushed when online. */
  append(evs: readonly Ev[], opts: { fromPeer?: boolean } = {}): void {
    const fresh = evs.filter((e) => !this.confirmedIds.has(e.id) && !this.pending.some((p) => p.id === e.id));
    if (!fresh.length) return;
    this.pending.push(...fresh);
    this.current.applyAll(fresh);
    if (!opts.fromPeer) void this.storage.savePending(this.meta());
    this.emitStatus();
    this.onChange?.();
    if (opts.fromPeer) {
      this.peerFlushTimer ??= setTimeout(() => {
        this.peerFlushTimer = undefined;
        this.flush();
      }, PEER_FLUSH_MS);
    } else {
      this.flushTimer ??= setTimeout(() => {
        this.flushTimer = undefined;
        this.flush();
      }, 0);
    }
  }

  /** Wake up reconnect immediately (e.g. browser `online` event). */
  reconnectNow(): void {
    if (this.closed || this.hubMismatch || !this.hubUrl || this.ws) return;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    this.connect();
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.flushTimer);
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.peerFlushTimer);
    this.ws?.close();
    this.ws = null;
    this.online = false;
    this.resolveInitial();
  }

  private meta(): SyncMeta {
    return { seq: this.seq, hubId: this.hubId, pending: this.pending };
  }

  private emitStatus(): void {
    this.onStatus?.(this.status);
  }

  private resolveInitial(): void {
    const done = this.initialDone;
    this.initialDone = null;
    done?.();
  }

  private rebuildModel(): void {
    const m = new Model();
    for (const f of this.confirmed) {
      const ev = checkFact(f);
      if (ev) m.apply(ev);
    }
    m.applyAll(this.pending);
    this.current = m;
  }

  private connect(): void {
    if (this.closed || this.hubMismatch || !this.hubUrl) return;
    const ws = new WebSocket(this.hubUrl);
    this.ws = ws;
    ws.addEventListener("open", () => {
      if (this.ws !== ws) return;
      this.online = true;
      this.caughtUp = false;
      this.inFlightIds.clear();
      this.sendHello();
      this.emitStatus();
    });
    ws.addEventListener("message", (ev) => {
      if (this.ws !== ws) return;
      const msg = parseHub(ev.data);
      if (msg) this.onMessage(msg);
    });
    ws.addEventListener("close", () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.online = false;
      this.caughtUp = false;
      this.inFlightIds.clear();
      this.emitStatus();
      if (!this.closed && !this.hubMismatch) {
        this.reconnectTimer ??= setTimeout(() => {
          this.reconnectTimer = undefined;
          this.connect();
        }, RECONNECT_MS);
      }
    });
  }

  private sendHello(): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ t: "hello", device: this.device, after: this.seq }));
    }
  }

  private onMessage(msg: HubSaid): void {
    if (msg.t === "events") return this.onEvents(msg);
    if (msg.t === "ack") return this.onAck(msg.ids);
    if (msg.t === "behind") return this.onBehind(msg.seq);
    this.onError(msg.message);
  }

  private isHubMismatch(hub: string | undefined): boolean {
    if (!hub) return false;
    if (!this.hubId) {
      this.hubId = hub;
      return false;
    }
    if (hub === this.hubId) return false;
    this.hubMismatch = true;
    this.online = false;
    this.ws?.close();
    this.emitStatus();
    this.resolveInitial();
    return true;
  }

  private onEvents(msg: Extract<HubSaid, { t: "events" }>): void {
    if (this.isHubMismatch(msg.hub)) return;
    const { added, startSeq } = this.extractFresh(msg.events, msg.seq);
    this.seq = Math.max(this.seq, msg.seq);
    const changed = this.integrateConfirmed(added);
    if (added.length) void this.storage.saveConfirmed(startSeq, added, this.meta());
    // Hold UI notifications during multi-batch catch-up so later privacy facts apply atomically
    // before any newly synced entries are rendered.
    if (!this.caughtUp && msg.head !== undefined && msg.seq < msg.head) {
      if (changed) this.catchUpDirty = true;
      this.emitStatus();
      return;
    }
    if (!this.caughtUp && (msg.head === undefined || msg.seq >= msg.head)) {
      this.caughtUp = true;
      this.resolveInitial();
    }
    const shouldNotify = changed || this.catchUpDirty;
    this.catchUpDirty = false;
    this.emitStatus();
    if (shouldNotify) this.onChange?.();
    this.flush();
  }

  private extractFresh(events: readonly HubFact[], seq: number): { added: HubFact[]; startSeq: number } {
    const first = seq - events.length + 1;
    const added: HubFact[] = [];
    let startSeq = this.seq + 1;
    for (let i = 0; i < events.length; i++) {
      const evSeq = first + i;
      const f = events[i];
      if (!f || evSeq <= this.seq || this.confirmedIds.has(f.id)) continue;
      if (!added.length) startSeq = evSeq;
      added.push(f);
    }
    return { added, startSeq };
  }

  private integrateConfirmed(added: readonly HubFact[]): boolean {
    let needsRebase = false;
    let changed = false;
    for (const f of added) {
      this.confirmed.push(f);
      this.confirmedIds.add(f.id);
      this.inFlightIds.delete(f.id);
      if (this.pending[0]?.id === f.id) {
        this.pending.shift();
      } else if (this.pending.length === 0) {
        const ev = checkFact(f);
        if (ev) {
          this.current.apply(ev);
          changed = true;
        }
      } else {
        const idx = this.pending.findIndex((p) => p.id === f.id);
        if (idx >= 0) this.pending.splice(idx, 1);
        needsRebase = true;
      }
    }
    if (needsRebase) {
      this.rebuildModel();
      changed = true;
    }
    return changed;
  }

  private onAck(ids: readonly string[]): void {
    for (const id of ids) {
      if (this.confirmedIds.has(id)) this.inFlightIds.delete(id);
    }
    if (this.inFlightIds.size === 0) this.flush();
  }

  private onBehind(serverSeq: number): void {
    this.inFlightIds.clear();
    if (serverSeq > this.seq) {
      this.caughtUp = false;
      this.sendHello();
    } else {
      this.flush();
    }
  }

  private onError(message: string): void {
    this.inFlightIds.clear();
    if (message.startsWith("already held:")) {
      this.caughtUp = false;
      this.sendHello();
    }
  }

  private flush(): void {
    if (
      !this.ws ||
      this.ws.readyState !== WebSocket.OPEN ||
      !this.caughtUp ||
      this.inFlightIds.size > 0 ||
      !this.pending.length ||
      this.hubMismatch
    ) {
      return;
    }
    const batch = this.pending.slice(0, MAX_PUSH);
    for (const e of batch) this.inFlightIds.add(e.id);
    this.ws.send(JSON.stringify({ t: "push", events: batch, after: this.seq }));
  }
}
