// Minimal frontmatter scalar reader — enough to read `wake:` / `retired:` without a
// YAML dependency. Pure and testable. Only handles scalar `key: value` lines, which
// is all the scheduler needs; richer frontmatter is left untouched.

export function readFrontmatter(content: string): Record<string, string> {
  const m = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return {};
  const out: Record<string, string> = {};
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1]!;
    let val = kv[2]!.trim();
    // strip surrounding quotes and trailing inline comments
    val = val.replace(/\s+#.*$/, "").trim();
    val = val.replace(/^["'](.*)["']$/, "$1");
    out[key] = val;
  }
  return out;
}
