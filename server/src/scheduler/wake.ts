// Pure `wake:` frontmatter writer. The executor uses setWake(content, null) to
// arm-before-act (clear a note's wake before firing it, so a failed run goes silent
// and is caught by the dead-man scan rather than re-firing); a run uses
// setWake(content, iso) to re-arm. Preserves the rest of the note exactly.

import { capture } from "../narrow.js";

// Tolerates leading whitespace before the fence and never emits it: this writer once
// left a residual blank line when dropping frontmatter, the re-arming run inserted the
// new block after it, and the resulting `\n---` was invisible to every byte-zero parser
// — silently killing all recurring specs on their second cycle.
const FM_RE = /^\uFEFF?\s*---\r?\n([\s\S]*?)\r?\n---[ \t]*\r?\n?/;

/** Strip leading blank lines so frontmatter (or the body) always starts at byte zero. */
const atByteZero = (s: string): string => s.replace(/^\uFEFF?\s*\n/, "");

export function setWake(content: string, iso: string | null): string {
  const m = FM_RE.exec(content);
  if (m) {
    const others = capture(m, 1)
      .split(/\r?\n/)
      .filter((l) => !/^wake:\s*/.test(l));
    const nonEmpty = others.filter((l) => l.trim() !== "");
    const rest = content.slice(m[0].length);
    if (!iso && nonEmpty.length === 0) {
      // removing the only key — drop the frontmatter block entirely
      return atByteZero(rest);
    }
    const keys = iso ? [...others, `wake: ${iso}`] : others;
    // collapse any leading/trailing blank lines inside the block
    const inner = keys.filter((l, i, a) => !(l.trim() === "" && (i === 0 || i === a.length - 1)));
    return `---\n${inner.join("\n")}\n---\n${rest}`;
  }
  if (!iso) return content; // nothing to remove
  return `---\nwake: ${iso}\n---\n${atByteZero(content)}`;
}
