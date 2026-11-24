// The hub, in the page, for the behavior stub (stub.ts): installed into the page by source text, in
// STUB's order, so each function uses nothing from outside itself.
import type { Ev } from "../../src/shared/events";

/** A connection to the hub in the page. */
interface HubPeer {
  say(m: unknown): void;
  close(): void;
}

/** The hub in the page (installHub), as its WebSocket (installSocket) reaches it. */
export interface HubSide {
  open: Set<HubPeer>;
  down: boolean;
  /** Soon, on a real task. */
  later: (fn: () => void) => void;
  /** A connection's message, answered. */
  hear: (peer: HubPeer, raw: string) => void;
  gone: (peer: HubPeer) => void;
}

/** The hub, in the page (installHub), and the WebSocket that reaches it (installSocket): they speak
 *  hub/src/hub.ts's protocol to the store's sync (docs/livestore.md), over the seeded log. A push is
 *  recorded as the drafts it carries (the record reads as it did before facts were stamped here);
 *  what the hub says comes a moment later, as a hub's would. */
export function installHub(): void {
  const test = window.__test;
  const log = test.log;
  const NAME = "test-hub";
  const listening = new Set<HubPeer>();
  // (On a real task, not a timer: the clock is frozen, and a hub's answer doesn't wait for it.)
  const channel = new MessageChannel();
  const queue: (() => void)[] = [];
  channel.port1.onmessage = () => queue.shift()?.();
  const take = (evs: Ev[]) => {
    log.push(...evs);
    for (const p of listening) p.say({ t: "events", events: evs, seq: log.length, hub: NAME });
  };
  const hub: HubSide = {
    open: new Set(),
    down: false,
    later: (fn) => {
      queue.push(fn);
      channel.port2.postMessage(null);
    },
    hear: (peer, raw) => {
      const m = JSON.parse(raw) as { t: string; after?: number; events?: Ev[] };
      if (m.t === "hello") {
        const after = Math.min(m.after ?? 0, log.length);
        peer.say({ t: "events", events: log.slice(after), seq: log.length, hub: NAME, head: log.length });
        listening.add(peer);
      } else if (m.t === "push" && m.events) {
        if (m.after !== undefined && m.after !== log.length)
          return peer.say({ t: "behind", seq: log.length, after: m.after });
        const evs = structuredClone(m.events);
        test.record(
          "append",
          evs.map((e) => ({ type: e.type, data: e.data })),
        );
        peer.say({ t: "ack", ids: evs.map((e) => e.id) });
        take(evs);
      }
    },
    gone: (peer) => {
      listening.delete(peer);
      hub.open.delete(peer);
    },
  };
  test.hub = hub;
  test.fromElsewhere = (evs) => take(structuredClone(evs));
  test.hubDown = (d) => {
    hub.down = d;
    if (d) for (const p of [...hub.open]) p.close();
  };
}

export function installSocket(): void {
  const hub = window.__test.hub;
  if (!hub) throw new Error("installHub runs first");
  class FakeSocket extends EventTarget implements HubPeer {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    readyState = 0;
    onopen: (() => void) | null = null;
    readonly url: string;
    constructor(url: string) {
      super();
      this.url = url;
      hub?.later(() => {
        if (hub.down) return this.close();
        this.readyState = 1;
        hub.open.add(this);
        this.onopen?.();
        this.dispatchEvent(new Event("open"));
      });
    }
    say(m: unknown): void {
      hub?.later(() => {
        if (this.readyState === 1) this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(m) }));
      });
    }
    send(raw: string): void {
      hub?.hear(this, raw);
    }
    close(): void {
      this.readyState = 3;
      hub?.gone(this);
      hub?.later(() => this.dispatchEvent(new CloseEvent("close")));
    }
  }
  window.WebSocket = FakeSocket as unknown as typeof WebSocket;
}
