// Pure repo-wide invariant rules (zero external parser dependencies).
import { type InvariantProblem } from "./invariants-rules.ts";
import { blank, buildLineStarts, isLineIgnored, lineAt, maskAllComments } from "./lib/scan.ts";

const ROOT_AGENT_CONTEXT_MAX_BYTES = 8_000;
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
  if (!clean || /[*{}<>…$?]|(?:\.\.\.)/.test(clean) || !clean.includes("/")) return null;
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
  const masked = source.replace(DOC_FENCE_RE, blank);
  for (const m of masked.matchAll(DOC_BACKTICK_PATH_RE)) {
    const candidate = normalizeDocCandidate(m[1] ?? "");
    if (!candidate) continue;
    const relFromDoc = dir ? `${dir}/${candidate}` : candidate;
    if (pathExists(candidate) || pathExists(relFromDoc)) continue;
    const line = lineAt(starts, m.index);
    if (isLineIgnored(lines, line, "invariant/broken-doc-paths", "invariant")) continue;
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
  const masked = maskAllComments(source);
  const out: InvariantProblem[] = [];
  const patterns = file.endsWith(".swift") ? [SWIFT_COPY_REF_RE] : [COPY_REF_RE, COPY_FN_REF_RE];
  for (const re of patterns) {
    for (const m of masked.matchAll(re)) {
      const key = m[1];
      if (!key || !key.includes(".") || catalogKeys.has(key)) continue;
      const line = lineAt(starts, m.index);
      if (isLineIgnored(lines, line, "invariant/copy-catalog-keys", "invariant")) continue;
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

const EXACT_SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const YAML_KV_RE = /^ {2}(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9@/_.-]+)):\s*(.+?)\s*$/;

function stripYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  const quote = trimmed[0];
  if (quote === '"' || quote === "'") {
    const end = trimmed.indexOf(quote, 1);
    return end > 0 ? trimmed.slice(1, end).trim() : trimmed;
  }
  const commentIdx = trimmed.indexOf(" #");
  return (commentIdx >= 0 ? trimmed.slice(0, commentIdx) : trimmed).trim();
}

function parseYamlEntry(line: string): [string, string] | null {
  const match = YAML_KV_RE.exec(line);
  if (!match) return null;
  const key = match[1] ?? match[2] ?? match[3];
  const value = match[4];
  return key && value ? [key, stripYamlScalar(value)] : null;
}

/** Parse flat `key: value` entries under a top-level YAML mapping section (2-space indented). */
export function parseYamlSectionMap(source: string, section: string): Map<string, string> {
  const map = new Map<string, string>();
  const headerRe = new RegExp(`^${section}:\\s*(?:#.*)?$`);
  let inSection = false;
  for (const line of source.split(/\r?\n/)) {
    if (!inSection) {
      inSection = headerRe.test(line);
      continue;
    }
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    if (!line.startsWith(" ")) break;
    const entry = parseYamlEntry(line);
    if (entry) map.set(entry[0], entry[1]);
  }
  return map;
}

function readJsonStringField(source: string, path: readonly string[]): string | null {
  try {
    let cur: unknown = JSON.parse(source);
    for (const seg of path) {
      if (typeof cur !== "object" || cur === null || !(seg in cur)) return null;
      cur = (cur as Record<string, unknown>)[seg];
    }
    return typeof cur === "string" ? cur.trim() : null;
  } catch {
    return null;
  }
}

export interface T3SyncInput {
  readonly sidebarPackageJson: string;
  readonly rootWorkspaceYaml: string;
  readonly releasePinJson: string;
  readonly vendorCommitSha: string | null;
  readonly vendorWorkspaceYaml: string | null;
  readonly vendorDirtyStatus: string | null;
}

function t3SyncIssue(file: string, subject: string, message: string): InvariantProblem {
  return { file, line: 1, rule: "invariant/t3-version-sync", subject, message };
}

function checkEffectPin(
  pkg: string,
  rootCatalog: ReadonlyMap<string, string>,
  rootOverrides: ReadonlyMap<string, string>,
  vendorCatalog: ReadonlyMap<string, string> | null,
): InvariantProblem[] {
  const cat = rootCatalog.get(pkg);
  if (!cat || !EXACT_SEMVER_RE.test(cat)) {
    return [
      t3SyncIssue(
        "pnpm-workspace.yaml",
        `catalog:${pkg}`,
        `\`catalog.${pkg}\` must be an exact version (got ${JSON.stringify(cat ?? null)}).`,
      ),
    ];
  }
  const out: InvariantProblem[] = [];
  const ovr = rootOverrides.get(pkg);
  if (ovr !== cat) {
    out.push(
      t3SyncIssue(
        "pnpm-workspace.yaml",
        `overrides:${pkg}`,
        `\`overrides.${pkg}\` (${ovr ?? "missing"}) must match \`catalog.${pkg}\` (${cat}).`,
      ),
    );
  }
  const vendorVer = vendorCatalog?.get(pkg);
  if (vendorVer && vendorVer !== cat) {
    out.push(
      t3SyncIssue(
        "pnpm-workspace.yaml",
        `vendor:${pkg}`,
        `note-agent \`${pkg}\` (${cat}) does not match \`vendor/t3code\` (${vendorVer}); align Effect before bumping T3.`,
      ),
    );
  }
  return out;
}

const FULL_SHA_RE = /^[0-9a-f]{40}$/;

function checkT3Pin(input: T3SyncInput): InvariantProblem[] {
  const out: InvariantProblem[] = [];
  const t3Dep = readJsonStringField(input.sidebarPackageJson, ["dependencies", "t3"]);
  const pinVersion = readJsonStringField(input.releasePinJson, ["version"]);
  const pinCommit = readJsonStringField(input.releasePinJson, ["commit"]);
  if (!t3Dep || !EXACT_SEMVER_RE.test(t3Dep)) {
    out.push(
      t3SyncIssue(
        "apps/sidebar/package.json",
        "sidebar-t3-dep",
        `\`apps/sidebar/package.json\` \`dependencies.t3\` must be an exact version (got ${JSON.stringify(t3Dep)}).`,
      ),
    );
  } else if (pinVersion !== t3Dep) {
    out.push(
      t3SyncIssue(
        "packages/agents/t3-release.json",
        "pin-t3-version",
        `\`packages/agents/t3-release.json\` pins \`t3@${pinVersion ?? "missing"}\`, but \`apps/sidebar/package.json\` has \`t3@${t3Dep}\`. Use \`pnpm bump:t3\` to keep client source and server binary lockstepped.`,
      ),
    );
  }
  if (!pinCommit || !FULL_SHA_RE.test(pinCommit)) {
    out.push(
      t3SyncIssue(
        "packages/agents/t3-release.json",
        "pin-t3-commit",
        `\`packages/agents/t3-release.json\` \`commit\` must be a 40-char git SHA (got ${JSON.stringify(pinCommit)}).`,
      ),
    );
  } else if (input.vendorCommitSha !== null && input.vendorCommitSha !== pinCommit) {
    out.push(
      t3SyncIssue(
        "packages/agents/t3-release.json",
        "vendor-t3-commit",
        `\`vendor/t3code\` is at \`${input.vendorCommitSha.slice(0, 8)}\`, but \`packages/agents/t3-release.json\` pins \`${pinCommit.slice(0, 8)}\` (\`t3@${pinVersion ?? "unknown"}\`). Update both together via \`pnpm bump:t3\`.`,
      ),
    );
  }
  return out;
}

/** Enforce lockstep between `apps/sidebar`'s `t3` package, `vendor/t3code`, and the shared `effect` version. */
export function checkT3Sync(input: T3SyncInput): InvariantProblem[] {
  const out = checkT3Pin(input);
  const rootCatalog = parseYamlSectionMap(input.rootWorkspaceYaml, "catalog");
  const rootOverrides = parseYamlSectionMap(input.rootWorkspaceYaml, "overrides");
  const vendorCatalog =
    input.vendorWorkspaceYaml !== null ? parseYamlSectionMap(input.vendorWorkspaceYaml, "catalog") : null;
  out.push(...checkEffectPin("effect", rootCatalog, rootOverrides, vendorCatalog));
  out.push(...checkEffectPin("@effect/platform-node", rootCatalog, rootOverrides, vendorCatalog));

  if (input.vendorDirtyStatus !== null && input.vendorDirtyStatus.trim().length > 0) {
    out.push(
      t3SyncIssue(
        "vendor/t3code",
        "vendor-readonly",
        "`vendor/t3code` has local modifications; upstream T3 submodule is read-only (reconcile in packages/agents/src/lib/ instead).",
      ),
    );
  }
  return out;
}
