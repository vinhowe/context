// Vim-style key sequences for the app's own normal mode (editors handle their own keys).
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

export function keyToken(e: KeyboardEvent): string | null {
  if (["Shift", "Control", "Alt", "Meta", "CapsLock", "Dead"].includes(e.key)) return null;
  const special = SPECIAL[e.key];
  const chorded = e.ctrlKey || e.metaKey || e.altKey;
  if (!special && !chorded) return e.key;
  let name = special ?? e.key;
  // ⌥ and ⌃ rewrite e.key on macOS (⌥j → ∆); use the physical key instead.
  if (!special && chorded) {
    if (e.code.startsWith("Key")) name = e.shiftKey ? e.code.slice(3) : e.code.slice(3).toLowerCase();
    else if (e.code.startsWith("Digit")) name = e.code.slice(5);
  }
  const mods = [e.ctrlKey && "C", e.metaKey && "D", e.altKey && "A", e.shiftKey && special && "S"].filter(Boolean);
  return `<${[...mods, name].join("-")}>`;
}

export type Bindings = Record<string, () => void>;

/** Accumulates tokens until they name a binding (or can't). Ambiguous prefixes wait briefly. */
export class KeySeq {
  private buf: string[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private bindings: () => Bindings,
    private onPending: (pending: string) => void,
  ) {}

  feed(tok: string): boolean {
    const b = this.bindings();
    const seq = [...this.buf, tok].join("");
    const exact = b[seq];
    const longer = Object.keys(b).some((k) => k !== seq && k.startsWith(seq));
    this.clearTimer();
    if (exact && !longer) {
      this.reset();
      exact();
      return true;
    }
    if (longer) {
      this.buf.push(tok);
      this.onPending(seq);
      this.timer = setTimeout(() => {
        this.reset();
        exact?.();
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
