/**
 * Keyboard events as vim key notation: `j`, `G`, `<CR>`, `<C-d>`, `<S-Tab>`. Pure, so the rules
 * for which keys the app may take are tested without a browser.
 */

/** The fields of a KeyboardEvent the notation depends on. */
export interface KeyInput {
  readonly key: string;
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

/**
 * The key's name, or null when the key is not the app's to take: IME composition, dead keys,
 * bare modifiers, and anything with Cmd or Alt, which belong to the OS, the browser, or produce
 * characters on macOS.
 */
const IGNORED = new Set(["Dead", "Process", "Unidentified"]);

export function keyName(input: KeyInput): string | null {
  if (input.isComposing || input.metaKey || input.altKey || IGNORED.has(input.key)) return null;
  return input.ctrlKey ? controlName(input.key) : plainName(input);
}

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
