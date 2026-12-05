// Per-machine window preferences (prefs.json in userData). Not part of the log: they describe
// this screen, not you.
import { join } from "node:path";
import type { LayoutChange, Side } from "$shared/ipc";
import { readJson, writeJson } from "./files.js";

export interface Prefs {
  pinned: boolean;
  /** Put away entirely: not on screen, and other windows get their space back. Right ⌘ twice or
   *  ⌥⇧P bring it back as it was. */
  hidden: boolean;
  side: Side;
  width: number;
}

const DEFAULTS: Prefs = { pinned: true, hidden: false, side: "right", width: 300 };

export class PrefsStore {
  private current: Prefs;
  private readonly file: string;

  constructor(dir: string) {
    this.file = join(dir, "prefs.json");
    this.current = { ...DEFAULTS, ...readJson<Partial<Prefs>>(this.file, {}) };
  }

  get(): Prefs {
    return this.current;
  }

  update(change: LayoutChange): Prefs {
    this.current = { ...this.current, ...change };
    writeJson(this.file, this.current, { pretty: true, onError: (e) => console.warn("[prefs] save failed", e) });
    return this.current;
  }
}
