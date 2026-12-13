// Shell-side coordinator for Context's Layer 2 (#overlay) WebContentsView.
// Projects shell-owned overlays (MRU, QuickSwitcher, session menu, omnibox, stage-drop) by priority,
// routes user events back from #overlay, and holds closing transitions across a layout flush so
// Layer 1 browser swaps reveal atomically without cross-task tab flashes.
import { sidebar } from "$lib/ipc";
import type {
  QuickSwitcherOverlayBridge,
  QuickSwitcherOverlayEvent,
  QuickSwitcherOverlaySnapshot,
} from "@context/agents";
import type {
  ContextOverlayActiveSurface,
  ContextOverlayEvent,
  ContextOverlayPlacement,
  ContextOverlayUpdate,
} from "$shared/context-overlay";
import { getContext, setContext, tick } from "svelte";

export type ContextOverlaySlotId = "mru" | "quick-switcher" | "session-menu" | "omnibox" | "find" | "stage-drop";

export type ContextOverlaySlotSpec = ContextOverlayPlacement & {
  readonly surface: ContextOverlayActiveSurface;
};

type TargetEvent<T extends ContextOverlayEvent["target"]> = Extract<ContextOverlayEvent, { readonly target: T }>;
type TargetHandler<T extends ContextOverlayEvent["target"]> = (event: TargetEvent<T>) => void;

export interface ContextOverlaySlotHandle {
  /** Publish or update this instance's overlay spec, taking ownership of the slot. */
  set(spec: ContextOverlaySlotSpec): void;
  /** Clear the slot only if this instance currently owns it (safe no-op for inactive split panes). */
  clear(): void;
  /** True while this handle is the active owner of its slot. */
  isOwner(): boolean;
  /** Subscribe to events for `target`, firing only while this handle owns its slot (unless `always: true`). */
  onEvent<T extends ContextOverlayEvent["target"]>(
    target: T,
    handler: TargetHandler<T>,
    opts?: { readonly always?: boolean },
  ): () => void;
}

const SLOT_PRIORITY: readonly ContextOverlaySlotId[] = [
  "mru",
  "quick-switcher",
  "session-menu",
  "omnibox",
  "find",
  "stage-drop",
];

const OVERLAY_CLIENT_CTX = Symbol("context-overlay-client");

export function setContextOverlayClient(client: ContextOverlayClient): ContextOverlayClient {
  return setContext(OVERLAY_CLIENT_CTX, client);
}

export function useContextOverlayClient(): ContextOverlayClient | null {
  return getContext<ContextOverlayClient | undefined>(OVERLAY_CLIENT_CTX) ?? null;
}

function nextAnimationFrame(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => resolve());
    else setTimeout(resolve, 0);
  });
}

export class ContextOverlayClient {
  private readonly slots = new Map<ContextOverlaySlotId, ContextOverlaySlotSpec>();
  private readonly slotOwners = new Map<ContextOverlaySlotId, symbol>();
  private readonly holdTokens = new Map<ContextOverlaySlotId, number>();
  private readonly activeHolds = new Set<ContextOverlaySlotId>();
  private readonly handlers = new Map<ContextOverlayEvent["target"], Set<(event: ContextOverlayEvent) => void>>();
  private seq = 0;
  private activeSlot: ContextOverlaySlotId | null = null;
  private deferQuickSwitcherHide = false;

  readonly quickSwitcherBridge: QuickSwitcherOverlayBridge = {
    update: (snapshot: QuickSwitcherOverlaySnapshot | null) => {
      if (snapshot) {
        this.deferQuickSwitcherHide = false;
        this.setSlot("quick-switcher", {
          focus: true,
          bounds: { kind: "full" },
          surface: { kind: "quick-switcher", snapshot },
        });
        return;
      }
      if (this.deferQuickSwitcherHide) {
        this.deferQuickSwitcherHide = false;
        this.deferClearSlot("quick-switcher");
        return;
      }
      this.setSlot("quick-switcher", null);
    },
    onEvent: (handler: (event: QuickSwitcherOverlayEvent) => void) =>
      this.onEvent("quick-switcher", ({ event }) => {
        if (event.type === "choose" || (event.type === "keydown" && event.key.key === "Enter")) {
          this.deferQuickSwitcherHide = true;
        } else if (event.type === "close") {
          this.deferQuickSwitcherHide = false;
        }
        handler(event);
      }),
  };

  connect(): () => void {
    const stop = sidebar.onContextOverlayEvent((event) => {
      const set = this.handlers.get(event.target);
      if (!set) return;
      for (const handler of [...set]) handler(event);
    });
    return () => {
      stop();
      this.slots.clear();
      this.slotOwners.clear();
      this.holdTokens.clear();
      this.activeHolds.clear();
      this.activeSlot = null;
      this.send({
        seq: ++this.seq,
        focus: false,
        bounds: { kind: "full" },
        surface: { kind: "none" },
      });
    };
  }

  onEvent<T extends ContextOverlayEvent["target"]>(target: T, handler: TargetHandler<T>): () => void {
    let set = this.handlers.get(target);
    if (!set) {
      set = new Set();
      this.handlers.set(target, set);
    }
    const wrapped = handler as (event: ContextOverlayEvent) => void;
    set.add(wrapped);
    return () => {
      set.delete(wrapped);
      if (set.size === 0) this.handlers.delete(target);
    };
  }

  /**
   * Create a token-owned handle for a shared Layer 2 slot so multiple mounted pane instances
   * (e.g. split BrowserViewports/Headers/AddressBars) can never clobber the active pane's overlay.
   */
  claimSlot(id: ContextOverlaySlotId): ContextOverlaySlotHandle {
    const token = Symbol(id);
    const isOwner = (): boolean => this.slotOwners.get(id) === token;
    return {
      set: (spec) => this.setSlot(id, spec, token),
      clear: () => this.setSlot(id, null, token),
      isOwner,
      onEvent: (target, handler, opts) =>
        this.onEvent(target, (event) => {
          if (opts?.always || isOwner()) handler(event);
        }),
    };
  }

  setSlot(id: ContextOverlaySlotId, spec: ContextOverlaySlotSpec | null, owner?: symbol): void {
    if (spec === null) {
      if (owner !== undefined && this.slotOwners.get(id) !== owner) return;
      // Preserve an active atomic commit hold until its post-flush hide completes.
      if (this.activeHolds.has(id)) return;
      this.slotOwners.delete(id);
      if (!this.slots.delete(id)) return;
    } else {
      this.cancelHold(id);
      if (owner !== undefined) this.slotOwners.set(id, owner);
      else this.slotOwners.delete(id);
      this.slots.set(id, spec);
    }
    this.sync();
  }

  /**
   * Execute `commit()` while keeping `id`'s last rendered Layer 2 frame visible across Svelte's
   * reactive tick + one animation frame, so Layer 1 browser bounds/tabs swap underneath before
   * Layer 2 hides. Cancels cleanly if `id` is re-opened before the frame completes.
   */
  commitAndHide(id: ContextOverlaySlotId, commit: () => void): void {
    const hadSlot = this.slots.has(id);
    const token = hadSlot ? this.beginHold(id) : 0;
    commit();
    if (!hadSlot) return;
    void tick()
      .then(() => nextAnimationFrame())
      .then(() => {
        if (this.holdTokens.get(id) !== token) return;
        this.holdTokens.delete(id);
        this.activeHolds.delete(id);
        this.slotOwners.delete(id);
        if (this.slots.delete(id)) this.sync();
      });
  }

  private deferClearSlot(id: ContextOverlaySlotId): void {
    if (!this.slots.has(id)) return;
    const token = this.beginHold(id);
    void tick()
      .then(() => nextAnimationFrame())
      .then(() => {
        if (this.holdTokens.get(id) !== token) return;
        this.holdTokens.delete(id);
        this.activeHolds.delete(id);
        this.slotOwners.delete(id);
        if (this.slots.delete(id)) this.sync();
      });
  }

  private beginHold(id: ContextOverlaySlotId): number {
    const token = (this.holdTokens.get(id) ?? 0) + 1;
    this.holdTokens.set(id, token);
    this.activeHolds.add(id);
    return token;
  }

  private cancelHold(id: ContextOverlaySlotId): void {
    this.activeHolds.delete(id);
    if (this.holdTokens.has(id)) {
      this.holdTokens.set(id, (this.holdTokens.get(id) ?? 0) + 1);
    }
  }

  private sync(): void {
    for (const id of SLOT_PRIORITY) {
      const spec = this.slots.get(id);
      if (spec) {
        this.activeSlot = id;
        this.send(
          spec.focus
            ? { seq: ++this.seq, focus: true, bounds: spec.bounds, surface: spec.surface }
            : { seq: ++this.seq, focus: false, bounds: spec.bounds, surface: spec.surface },
        );
        return;
      }
    }
    if (this.activeSlot === null) return;
    this.activeSlot = null;
    this.send({
      seq: ++this.seq,
      focus: false,
      bounds: { kind: "full" },
      surface: { kind: "none" },
    });
  }

  private send(update: ContextOverlayUpdate): void {
    sidebar.contextOverlayUpdate(update);
  }
}
