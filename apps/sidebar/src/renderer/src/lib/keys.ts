// Vim-style key sequences for the app's own normal mode (editors handle their own keys).
import type { Feature } from "$shared/features";

// Tokens: printable keys as themselves ("g", "G", "?", ":"), everything else in <…> form:
// <CR> <Esc> <Space> <Tab> <Up> <Down> <C-d> <D-k> (D = ⌘) <A-1> (A = ⌥), <S-…> only for
// non-printables.

const SPECIAL: Record<string, string> = {
  Enter: "CR",
  Escape: "Esc",
  " ": "Space",
  Tab: "Tab",
  Backspace: "BS",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
};

const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "Dead"]);

export function keyToken(e: KeyboardEvent): string | null {
  if (MODIFIER_KEYS.has(e.key)) return null;
  const special = SPECIAL[e.key];
  const chorded = e.ctrlKey || e.metaKey || e.altKey;
  if (!special && !chorded) return e.key;
  return `<${[...modifiers(e, !!special), special ?? physicalKey(e)].join("-")}>`;
}

function modifiers(e: KeyboardEvent, special: boolean): string[] {
  const mods: string[] = [];
  if (e.ctrlKey) mods.push("C");
  if (e.metaKey) mods.push("D");
  if (e.altKey) mods.push("A");
  if (e.shiftKey && special) mods.push("S");
  return mods;
}

/** ⌥ and ⌃ rewrite e.key on macOS (⌥j → ∆); use the physical key instead. */
function physicalKey(e: KeyboardEvent): string {
  if (e.code.startsWith("Key")) return e.shiftKey ? e.code.slice(3) : e.code.slice(3).toLowerCase();
  if (e.code.startsWith("Digit")) return e.code.slice(5);
  return e.key;
}

const LIST_KEYS: Record<string, 1 | -1> = { ArrowDown: 1, ArrowUp: -1 };
const LIST_CTRL_KEYS: Record<string, 1 | -1> = { n: 1, j: 1, p: -1, k: -1 };

/** Moving through a list (the finder, the # picker): ↓ ↑, or ⌃n ⌃p (⌃j ⌃k). 0 for other keys. */
export function listStep(e: KeyboardEvent): 1 | -1 | 0 {
  return LIST_KEYS[e.key] ?? (e.ctrlKey ? LIST_CTRL_KEYS[e.key] : undefined) ?? 0;
}

/** What a key sequence does, and the feature that is (features.ts). */
export interface Binding {
  f: Feature;
  run: () => void;
}
export type Bindings = Record<string, Binding>;

/** Accumulates tokens until they name a binding (or can't). Ambiguous prefixes wait briefly.
 *  onRun hears each binding as it runs, with the sequence that ran it. */
export class KeySeq {
  private buf: string[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private bindings: () => Bindings,
    private onPending: (pending: string) => void,
    private onRun: (b: Binding, seq: string) => void = () => undefined,
  ) {}

  private run(b: Binding, seq: string): void {
    this.onRun(b, seq);
    b.run();
  }

  feed(tok: string): boolean {
    const b = this.bindings();
    const seq = [...this.buf, tok].join("");
    const exact = b[seq];
    const longer = Object.keys(b).some((k) => k !== seq && k.startsWith(seq));
    this.clearTimer();
    if (exact && !longer) {
      this.reset();
      this.run(exact, seq);
      return true;
    }
    if (longer) {
      this.buf.push(tok);
      this.onPending(seq);
      this.timer = setTimeout(() => {
        this.reset();
        if (exact) this.run(exact, seq);
      }, 900);
      return true;
    }
    const hadPrefix = this.buf.length > 0;
    this.reset();
    return hadPrefix ? this.feed(tok) : false;
  }

  reset(): void {
    this.clearTimer();
    this.buf = [];
    this.onPending("");
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
