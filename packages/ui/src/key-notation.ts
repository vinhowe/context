/**
 * Keyboard events as vim key notation: `j`, `G`, `<CR>`, `<C-d>`, `<S-Tab>`, `<D-k>`, `<A-1>`.
 * Pure and DOM-free so keyboard rules are tested directly in Node.
 */

/** The fields of a KeyboardEvent the notation depends on. */
export interface KeyInput {
  readonly key: string;
  readonly code?: string | undefined;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly isComposing: boolean;
}

const NAMED: Readonly<Record<string, string>> = {
  Enter: "CR",
  Escape: "Esc",
  Tab: "Tab",
  Backspace: "BS",
  Delete: "Del",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  PageUp: "PageUp",
  PageDown: "PageDown",
  Home: "Home",
  End: "End",
  " ": "Space",
};

const IGNORED = new Set(["Dead", "Process", "Unidentified"]);
const MODIFIER_ONLY = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "Dead", "Process", "Unidentified"]);

function controlName(key: string): string | null {
  if (key === "[") return "<Esc>";
  const named = NAMED[key];
  if (named) return `<C-${named}>`;
  // Ctrl with Shift reports the shifted key on some layouts; vim folds both to the letter.
  return /^[a-zA-Z]$/.test(key) ? `<C-${key.toLowerCase()}>` : null;
}

function plainName({ key, shiftKey }: KeyInput): string | null {
  const named = NAMED[key];
  if (named) return shiftKey && key !== " " ? `<S-${named}>` : `<${named}>`;
  // Printable characters (one code point) already carry Shift: `J`, `?`, `:`.
  return /^.$/u.test(key) ? key : null;
}

/**
 * Strict vim key name for app navigation (drops IME composition, dead keys, bare modifiers, and
 * Cmd/Alt chords which belong to the OS, browser, or macOS character entry).
 */
export function keyName(input: KeyInput): string | null {
  if (input.isComposing || input.metaKey || input.altKey || IGNORED.has(input.key)) return null;
  return input.ctrlKey ? controlName(input.key) : plainName(input);
}

/** ⌥ and ⌃ rewrite `e.key` on macOS (⌥j → ∆); recover the physical key from `e.code`. */
function physicalKey(input: KeyInput): string {
  const code = input.code ?? "";
  if (code.startsWith("Key")) return input.shiftKey ? code.slice(3) : code.slice(3).toLowerCase();
  if (code.startsWith("Digit")) return code.slice(5);
  return input.key;
}

function chordModifiers(input: KeyInput, named: boolean): string[] {
  const mods: string[] = [];
  if (input.ctrlKey) mods.push("C");
  if (input.metaKey) mods.push("D");
  if (input.altKey) mods.push("A");
  if (input.shiftKey && named) mods.push("S");
  return mods;
}

/**
 * Full chord token for app-wide shortcut tables: printable keys as themselves (`g`, `G`, `?`, `:`),
 * everything else in `<…>` form (`<CR>`, `<C-d>`, `<D-k>` for ⌘, `<A-1>` for ⌥).
 */
export function keyToken(input: KeyInput): string | null {
  if (input.isComposing || MODIFIER_ONLY.has(input.key)) return null;
  const named = NAMED[input.key];
  const chorded = input.ctrlKey || input.metaKey || input.altKey;
  if (!named && !chorded) return input.key;
  return `<${[...chordModifiers(input, !!named), named ?? physicalKey(input)].join("-")}>`;
}

/** Splits `g<C-d>` into `["g", "<C-d>"]`. */
export function parseKeys(sequence: string): string[] {
  const keys: string[] = [];
  for (let index = 0; index < sequence.length;) {
    if (sequence[index] === "<") {
      const end = sequence.indexOf(">", index);
      if (end > index + 1) {
        keys.push(sequence.slice(index, end + 1));
        index = end + 1;
        continue;
      }
    }
    const char = String.fromCodePoint(sequence.codePointAt(index) ?? 0);
    keys.push(char);
    index += char.length;
  }
  return keys;
}

const LIST_KEYS: Readonly<Record<string, 1 | -1>> = { ArrowDown: 1, ArrowUp: -1 };
const LIST_CTRL_KEYS: Readonly<Record<string, 1 | -1>> = { n: 1, j: 1, p: -1, k: -1 };

/** Moving through a list (finder, picker): ↓ ↑, or ⌃n ⌃p (⌃j ⌃k). 0 for other keys. */
export function listStep(input: KeyInput): 1 | -1 | 0 {
  if (input.isComposing || input.metaKey || input.altKey) return 0;
  return LIST_KEYS[input.key] ?? (input.ctrlKey ? LIST_CTRL_KEYS[input.key] : undefined) ?? 0;
}
