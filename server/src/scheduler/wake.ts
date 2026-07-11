// Pure `wake:` frontmatter writer. The executor uses setWake(content, null) to
// arm-before-act (clear a note's wake before firing it, so a failed run goes silent
// and is caught by the dead-man scan rather than re-firing); a run uses
// setWake(content, iso) to re-arm. Preserves the rest of the note exactly.

const FM_RE = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*\r?\n?/;

export function setWake(content: string, iso: string | null): string {
  const m = content.match(FM_RE);
  if (m) {
    const others = m[1]!.split(/\r?\n/).filter((l) => !/^wake:\s*/.test(l));
    const nonEmpty = others.filter((l) => l.trim() !== "");
    const rest = content.slice(m[0].length);
    if (!iso && nonEmpty.length === 0) {
      // removing the only key — drop the frontmatter block entirely
      return rest;
    }
    const keys = iso ? [...others, `wake: ${iso}`] : others;
    // collapse any leading/trailing blank lines inside the block
    const inner = keys.filter((l, i, a) => !(l.trim() === "" && (i === 0 || i === a.length - 1)));
    return `---\n${inner.join("\n")}\n---\n${rest}`;
  }
  if (!iso) return content; // nothing to remove
  return `---\nwake: ${iso}\n---\n${content}`;
}
