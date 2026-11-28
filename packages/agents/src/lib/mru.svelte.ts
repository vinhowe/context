// Reactive MRU history and switcher modal state shared across Agents switchers.
import { nav } from "../keys/nav.svelte";
import type { SwitchTarget } from "./switcher";

const STORAGE_KEY = "context-agents:mru";
const MAX_ENTRIES = 40;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export type SwitcherMode = "closed" | "quick" | "mru";

function readStorage(storage: StorageLike | null): string[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: string[] = [];
    for (const item of parsed) {
      if (typeof item === "string" && item.length > 0 && !out.includes(item)) {
        out.push(item);
        if (out.length >= MAX_ENTRIES) break;
      }
    }
    return out;
  } catch {
    return [];
  }
}

function writeStorage(storage: StorageLike | null, entries: readonly string[]): void {
  if (!storage) return;
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // Ignore storage quota or disabled storage.
  }
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export class MruSwitcherStore {
  readonly #storage: StorageLike | null;
  entries = $state<readonly string[]>([]);
  mode = $state<SwitcherMode>("closed");
  mruItems = $state<readonly SwitchTarget[]>([]);
  mruIndex = $state(0);
  mruPending = $state("");

  constructor(storage: StorageLike | null = defaultStorage()) {
    this.#storage = storage;
    this.entries = readStorage(storage);
  }

  record(key: string): void {
    if (!key || this.entries[0] === key) return;
    const next = [key, ...this.entries.filter((item) => item !== key)].slice(0, MAX_ENTRIES);
    this.entries = next;
    writeStorage(this.#storage, next);
  }

  openQuick(): void {
    nav.closePicker();
    nav.help = false;
    this.mruItems = [];
    this.mruIndex = 0;
    this.mode = "quick";
  }

  toggleQuick(): void {
    if (this.mode === "quick") this.close();
    else this.openQuick();
  }

  stepMru(items: readonly SwitchTarget[], delta: 1 | -1): void {
    if (this.mode !== "mru") {
      if (items.length === 0) return;
      nav.closePicker();
      nav.help = false;
      this.mruItems = items;
      this.mruIndex = items.length > 1 ? (delta > 0 ? 1 : items.length - 1) : 0;
      this.mruPending = "";
      this.mode = "mru";
      return;
    }
    this.moveMru(delta, true);
  }

  moveMru(delta: number, wrap = false): void {
    if (this.mode !== "mru") return;
    const count = this.mruItems.length;
    if (count === 0) return;
    this.mruIndex = wrap
      ? (((this.mruIndex + delta) % count) + count) % count
      : Math.max(0, Math.min(count - 1, this.mruIndex + delta));
  }

  jumpMru(target: "top" | "bottom" | number): void {
    if (this.mode !== "mru") return;
    const count = this.mruItems.length;
    if (count === 0) return;
    if (target === "top") this.mruIndex = 0;
    else if (target === "bottom") this.mruIndex = count - 1;
    else this.mruIndex = Math.max(0, Math.min(count - 1, target));
  }

  setMruPending(text: string): void {
    this.mruPending = text;
  }

  hoverMru(index: number): void {
    if (this.mode === "mru" && index >= 0 && index < this.mruItems.length) {
      this.mruIndex = index;
    }
  }

  commitMru(): SwitchTarget | null {
    if (this.mode !== "mru") return null;
    const chosen = this.mruItems[this.mruIndex] ?? null;
    this.close();
    return chosen;
  }

  close(): void {
    this.mode = "closed";
    this.mruItems = [];
    this.mruIndex = 0;
    this.mruPending = "";
  }
}

export const mruStore = new MruSwitcherStore();
