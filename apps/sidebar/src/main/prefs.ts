// Per-machine window preferences (prefs.json in userData). Not part of the log: they describe
// this screen, not you.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { LayoutChange, Side } from "$shared/ipc";
import { writeAtomic } from "./files.js";

export interface Prefs {
  pinned: boolean;
  /** Put away entirely: not on screen, and other windows get their space back. Right ⌥ twice or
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
    this.current = { ...DEFAULTS, ...read(this.file) };
  }

  get(): Prefs {
    return this.current;
  }

  update(change: LayoutChange): Prefs {
    this.current = { ...this.current, ...change };
    try {
      writeAtomic(this.file, JSON.stringify(this.current, null, 2));
    } catch (e) {
      console.warn("[prefs] save failed", e);
    }
    return this.current;
  }
}

function read(file: string): Partial<Prefs> {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Partial<Prefs>;
  } catch {
    return {}; // first run
  }
}
