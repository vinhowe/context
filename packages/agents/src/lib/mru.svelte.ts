// Reactive MRU history and switcher modal state shared across Agents switchers.
import { nav } from "../keys/nav.svelte";

const STORAGE_KEY = "context-agents:mru";
const MAX_ENTRIES = 40;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export type SwitcherMode = "closed" | "quick";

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
    this.mode = "quick";
  }

  toggleQuick(): void {
    if (this.mode === "quick") this.close();
    else this.openQuick();
  }

  close(): void {
    this.mode = "closed";
  }
}

export const mruStore = new MruSwitcherStore();
