// ⌥Tab: MRU switcher with app-switcher semantics. Hold ⌥, tap Tab to walk the stack, release ⌥ to
// switch. Routes to the Context window (task workspaces) when Context is focused, and to the
// docked Sidebar strip (outliner threads) otherwise. Release is read from hardware modifier state.
import { globalShortcut } from "electron";
import type { CyclePhase } from "../shared/ipc.js";
import type { ContextWindow } from "./context-window.js";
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
  private context: ContextWindow | null = null;
  private target: "sidebar" | "context" = "sidebar";

  constructor(
    private readonly sidebar: SidebarWindow,
    private readonly native: NativeWM | null,
  ) {}

  attachContext(context: ContextWindow): void {
    this.context = context;
  }

  get active(): boolean {
    return this.poll !== null;
  }

  private push(phase: CyclePhase): void {
    if (this.target === "context") this.context?.send("win:cycle", phase);
    else this.sidebar.push("win:cycle", phase);
  }

  step(delta: number): void {
    this.lastStep = Date.now();
    if (this.active) {
      this.push({ phase: "step", delta });
      return;
    }
    this.target = this.context?.baseWindow()?.isFocused() ? "context" : "sidebar";
    if (this.target === "sidebar") this.sidebar.reveal();
    this.push({ phase: "start", delta });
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
    this.push({ phase: commit ? "commit" : "cancel" });
    if (this.target !== "sidebar" || !this.sidebar.transient()) return;
    setTimeout(() => {
      if (!this.sidebar.hasKeyboard()) this.sidebar.win.hide();
    }, LINGER_MS);
  }
}
