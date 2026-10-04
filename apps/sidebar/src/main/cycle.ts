// ⌥Tab: thread switcher with app-switcher semantics. Hold ⌥, tap Tab to walk the focus stack,
// release ⌥ to switch. Works without focusing the sidebar: release is read from the hardware
// modifier state, not a key-up we might miss.
import { globalShortcut } from "electron";
import type { SidebarWindow } from "./window.js";
import { OPTION_FLAG, type NativeWM } from "./wm.js";

const POLL_MS = 20;
/** Without the native addon, ⌥ counts as released this long after the last Tab. */
const HELD_GUESS_MS = 700;
/** A transient sidebar stays up this long after a switch, so you see where you landed. */
const LINGER_MS = 900;

export class Cycle {
  private poll: NodeJS.Timeout | null = null;
  private lastStep = 0;

  constructor(
    private readonly sidebar: SidebarWindow,
    private readonly native: NativeWM | null,
  ) {}

  get active(): boolean {
    return this.poll !== null;
  }

  step(delta: number): void {
    this.lastStep = Date.now();
    this.sidebar.reveal();
    if (this.active) {
      this.sidebar.push("win:cycle", { phase: "step", delta });
      return;
    }
    this.sidebar.push("win:cycle", { phase: "start", delta });
    try {
      globalShortcut.register("Escape", () => {
        this.end(false);
      });
    } catch {
      /* best effort */
    }
    this.poll = setInterval(() => {
      if (!this.held()) this.end(true);
    }, POLL_MS);
  }

  private held(): boolean {
    return this.native ? (this.native.modifierFlags() & OPTION_FLAG) !== 0 : Date.now() - this.lastStep < HELD_GUESS_MS;
  }

  end(commit: boolean): void {
    if (!this.poll) return;
    clearInterval(this.poll);
    this.poll = null;
    globalShortcut.unregister("Escape");
    this.sidebar.push("win:cycle", { phase: commit ? "commit" : "cancel" });
    if (!this.sidebar.transient()) return;
    setTimeout(() => {
      if (!this.sidebar.hasKeyboard()) this.sidebar.win.hide();
    }, LINGER_MS);
  }
}
