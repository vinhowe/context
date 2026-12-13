// ⌥Tab and ⌃Tab: MRU switchers with app-switcher semantics. Hold modifier, tap Tab to walk the
// stack, release modifier to switch. Release is read directly from hardware modifier state so
// fast taps never hang waiting on renderer keyup events across WebContents focus boundaries.
import { globalShortcut } from "electron";
import type { CyclePhase } from "../shared/ipc.js";
import type { ContextWindow } from "./context-window.js";
import type { SidebarWindow } from "./window.js";
import { CONTROL_FLAG, OPTION_FLAG, type NativeWM } from "./wm.js";

const POLL_MS = 20;
/** Without the native addon, the modifier counts as released this long after the last Tab. */
const HELD_GUESS_MS = 700;
/** A transient sidebar stays up this long after a switch, so you see where you landed. */
const LINGER_MS = 900;

type CycleMode = "option" | "control";

export class Cycle {
  private poll: NodeJS.Timeout | null = null;
  private lastStep = 0;
  private context: ContextWindow | null = null;
  private target: "sidebar" | "context" = "sidebar";
  private mode: CycleMode = "option";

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
    if (this.mode === "control") {
      this.context?.send("win:task-cycle", phase);
      return;
    }
    if (this.target === "context") this.context?.send("win:cycle", phase);
    else this.sidebar.push("win:cycle", phase);
  }

  /** Step Option+Tab (Context workspace MRU when Context is focused, docked Sidebar otherwise). */
  step(delta: number): void {
    this.stepMode("option", delta);
  }

  /** Step Ctrl+Tab (Context task MRU with hardware Control-key release detection). */
  stepControl(delta: number): void {
    this.stepMode("control", delta);
  }

  private stepMode(nextMode: CycleMode, delta: number): void {
    this.lastStep = Date.now();
    if (this.active && this.mode === nextMode) {
      this.push({ phase: "step", delta });
      return;
    }
    if (this.active) this.end(false);
    this.mode = nextMode;
    this.target = nextMode === "control" || this.context?.baseWindow()?.isFocused() ? "context" : "sidebar";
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
    if (!this.native) return Date.now() - this.lastStep < HELD_GUESS_MS;
    const flag = this.mode === "control" ? CONTROL_FLAG : OPTION_FLAG;
    return (this.native.modifierFlags() & flag) !== 0;
  }

  /** Stop polling silently when the renderer already committed/cancelled via click, Enter, or Esc. */
  clear(): void {
    if (!this.poll) return;
    clearInterval(this.poll);
    this.poll = null;
    try {
      globalShortcut.unregister("Escape");
    } catch {
      /* best effort */
    }
  }

  end(commit: boolean): void {
    if (!this.poll) return;
    const mode = this.mode;
    const target = this.target;
    this.clear();
    if (mode === "control") this.context?.send("win:task-cycle", { phase: commit ? "commit" : "cancel" });
    else if (target === "context") this.context?.send("win:cycle", { phase: commit ? "commit" : "cancel" });
    else this.sidebar.push("win:cycle", { phase: commit ? "commit" : "cancel" });
    if (mode !== "option" || target !== "sidebar" || !this.sidebar.transient()) return;
    setTimeout(() => {
      if (!this.sidebar.hasKeyboard()) this.sidebar.win.hide();
    }, LINGER_MS);
  }
}
