// Minimal frontmatter scalar reader — enough to read `wake:` / `retired:` without a
// YAML dependency. Pure and testable. Only handles scalar `key: value` lines, which
// is all the scheduler needs; richer frontmatter is left untouched.

import { capture } from "../narrow.js";

export function readFrontmatter(content: string): Record<string, string> {
  // Tolerate leading whitespace/BOM before the opening fence. Requiring `---` at byte
  // zero once blinded the scheduler to every spec: a disarm left a residual blank line,
  // the re-arming run inserted fresh frontmatter after it, and `\n---` never parsed again.
  const m = /^\uFEFF?\s*---\r?\n([\s\S]*?)\r?\n---/.exec(content);
  if (!m) return {};
  const out: Record<string, string> = {};
  for (const line of capture(m, 1).split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!kv) continue;
    const key = capture(kv, 1);
    let val = capture(kv, 2).trim();
    // strip surrounding quotes and trailing inline comments
    val = val.replace(/\s+#.*$/, "").trim();
    val = val.replace(/^["'](.*)["']$/, "$1");
    out[key] = val;
  }
  return out;
}
