// Pure repo-wide invariant rules (zero external parser dependencies).
// Extracted from scripts/invariants-rules.ts so repo-wide checks and per-file source rules
// stay in cohesive, well-sized modules.
import { buildLineStarts, lineAt } from "./design-scan.ts";
import { hasIgnoreComment, type InvariantProblem, maskComments } from "./invariants-rules.ts";

/** Hard budget for always-loaded root agent instructions (`AGENTS.md` + `CLAUDE.md`). */
const ROOT_AGENT_CONTEXT_MAX_BYTES = 8_000;
// Hard budget per scoped subsystem instruction file (apps/<name>/CLAUDE.md, packages/<name>/CLAUDE.md, etc.).
const SCOPED_AGENT_CONTEXT_MAX_BYTES = 3_000;

const CATALOG_ENTRY_RE = /^\[entries\."([^"]+)"\]/gm;
const COPY_REF_RE = /(?:<Copy\b[^>]*\bid|<Text\b[^>]*\bid|\bcopyId)\s*=\s*["']([a-z][a-z0-9_.-]+)["']/g;
const COPY_FN_REF_RE = /\b(?:copy|variant)\(\s*["']([a-z][a-z0-9_.-]+)["']/g;
const SWIFT_COPY_REF_RE = /\b(?:CopyText|entry|showError)\(\s*id:\s*"([a-z][a-z0-9_.-]+)"/g;
const ALLOWED_AGENTS_UI_PRIMITIVES = new Set([
  "badge",
  "button",
  "floatingbar",
  "floatingsurface",
  "icon",
  "icons",
  "kbd",
  "separator",
  "tooltip",
]);
const DOC_BACKTICK_PATH_RE =
  /`((?:apps|packages|crates|scripts|docs|copy|hub|ops|src|tests|native)\/[A-Za-z0-9_./-]+)`/g;
const DOC_FENCE_RE = /```[\s\S]*?```/g;

const estTokens = (bytes: number): number => Math.ceil(bytes / 4);

/** Parse all `[entries."<id>"]` keys declared in `copy/catalog.toml`. */
export function parseCatalogKeys(tomlSource: string): Set<string> {
  const keys = new Set<string>();
  for (const m of tomlSource.matchAll(CATALOG_ENTRY_RE)) {
    if (m[1]) keys.add(m[1]);
  }
  return keys;
}

function normalizeDocCandidate(raw: string): string | null {
  const clean = raw.replace(/:\d+(?:-\d+)?$/, "").replace(/\/$/, "");
  if (!clean || /[*{}<>…$?]|(?:\.\.\.)/.test(clean)) return null;
  if (!clean.includes("/") || clean.endsWith("/")) return null;
  return clean;
}

/** Verify backticked repo file paths in active `.md` docs actually exist on disk. */
export function checkDocPaths(
  file: string,
  source: string,
  pathExists: (relPath: string) => boolean,
): InvariantProblem[] {
  const starts = buildLineStarts(source);
  const lines = source.split("\n");
  const out: InvariantProblem[] = [];
  const dir = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "";
  const masked = source.replace(DOC_FENCE_RE, (m) => m.replace(/[^\n]/g, " "));
  for (const m of masked.matchAll(DOC_BACKTICK_PATH_RE)) {
    const candidate = normalizeDocCandidate(m[1] ?? "");
    if (!candidate) continue;
    const relFromDoc = dir ? `${dir}/${candidate}` : candidate;
    if (pathExists(candidate) || pathExists(relFromDoc)) continue;
    const line = lineAt(starts, m.index);
    if (hasIgnoreComment(lines, line, "invariant/broken-doc-paths")) continue;
    out.push({
      file,
      line,
      rule: "invariant/broken-doc-paths",
      subject: candidate,
      message: `Broken doc path \`${candidate}\` (not found at repo root or relative to ${file}).`,
    });
  }
  return out;
}

/** Detect macOS case-insensitive filename collisions across tracked repository paths. */
export function checkCaseCollisions(paths: readonly string[]): InvariantProblem[] {
  const seen = new Map<string, string>();
  const out: InvariantProblem[] = [];
  for (const p of paths) {
    const lower = p.toLowerCase();
    const first = seen.get(lower);
    if (first && first !== p) {
      out.push({
        file: p,
        line: 1,
        rule: "invariant/no-case-collision",
        subject: lower,
        message: `Case-insensitive path collision with \`${first}\` (breaks macOS checkout on photon).`,
      });
    } else {
      seen.set(lower, p);
    }
  }
  return out;
}

/** Ensure shared UI primitives dirs keep only non-focus-trapping primitives. */
export function checkAgentsUiPrimitives(names: readonly string[], baseDir = "packages/ui/src"): InvariantProblem[] {
  const out: InvariantProblem[] = [];
  for (const name of names) {
    const stem = name.replace(/\.svelte$/i, "").toLowerCase();
    if (ALLOWED_AGENTS_UI_PRIMITIVES.has(stem)) continue;
    out.push({
      file: `${baseDir}/${name}`,
      line: 1,
      rule: "invariant/agents-ui-primitives",
      subject: stem,
      message: `Disallowed primitive \`${name}\` in ${baseDir} (focus-trapping controls break vim key ownership; allowed: badge, button, floatingbar, floatingsurface, icon, icons, kbd, separator).`,
    });
  }
  return out;
}

/** Verify every static `copy("...")`, `variant("...")`, `<Copy id="...">`, `<Text id="...">` exists in `copy/catalog.toml`. */
export function checkCopyCatalogRefs(
  file: string,
  source: string,
  catalogKeys: ReadonlySet<string>,
): InvariantProblem[] {
  if (file.endsWith(".test.ts")) return [];
  const starts = buildLineStarts(source);
  const lines = source.split("\n");
  const masked = maskComments(source).replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, " "));
  const out: InvariantProblem[] = [];
  const patterns = file.endsWith(".swift") ? [SWIFT_COPY_REF_RE] : [COPY_REF_RE, COPY_FN_REF_RE];
  for (const re of patterns) {
    for (const m of masked.matchAll(re)) {
      const key = m[1];
      if (!key || !key.includes(".") || catalogKeys.has(key)) continue;
      const line = lineAt(starts, m.index);
      if (hasIgnoreComment(lines, line, "invariant/copy-catalog-keys")) continue;
      out.push({
        file,
        line,
        rule: "invariant/copy-catalog-keys",
        subject: key,
        message: `Unknown copy catalog key \`${key}\` (not found under \`[entries."${key}"]\` in copy/catalog.toml).`,
      });
    }
  }
  return out;
}

export interface AgentContextFile {
  readonly path: string;
  readonly bytes: number;
}

/** Enforce hard byte/token budgets on always-loaded root and scoped agent instruction docs. */
export function checkAgentContextBudget(
  files: readonly AgentContextFile[],
  rootMaxBytes = ROOT_AGENT_CONTEXT_MAX_BYTES,
  scopedMaxBytes = SCOPED_AGENT_CONTEXT_MAX_BYTES,
): InvariantProblem[] {
  const out: InvariantProblem[] = [];
  let rootBytes = 0;
  let rootPrimary = "AGENTS.md";
  for (const f of files) {
    if (f.path === "AGENTS.md" || f.path === "CLAUDE.md") {
      rootBytes += f.bytes;
      if (f.path === "AGENTS.md") rootPrimary = f.path;
      continue;
    }
    if (f.bytes > scopedMaxBytes) {
      out.push({
        file: f.path,
        line: 1,
        rule: "invariant/agent-context-budget",
        subject: f.path,
        message: `Scoped agent doc is ${String(f.bytes)} bytes (~${String(estTokens(f.bytes))} tokens), over ${String(scopedMaxBytes)}-byte (~${String(estTokens(scopedMaxBytes))}-token) budget; move detail into DESIGN.md or docs/.`,
      });
    }
  }
  if (rootBytes > rootMaxBytes) {
    out.push({
      file: rootPrimary,
      line: 1,
      rule: "invariant/agent-context-budget",
      subject: "root-context",
      message: `Always-loaded root agent context (AGENTS.md + CLAUDE.md) is ${String(rootBytes)} bytes (~${String(estTokens(rootBytes))} tokens), over ${String(rootMaxBytes)}-byte (~${String(estTokens(rootMaxBytes))}-token) budget; trim or link out to scoped docs.`,
    });
  }
  return out;
}
