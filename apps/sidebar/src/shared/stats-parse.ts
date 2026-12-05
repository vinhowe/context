// Pure parsers for `df -kP` disk output, `~/.ssh/config` host discovery, and SLOC language rules.

export interface ParsedDf {
  totalGb: number;
  availGb: number;
  usedPct: number;
}

const KIB_PER_GIB = 1024 * 1024;

/** Parse `df -kP /` (or macOS `df -k /`) output. Uses `total - avail` for used space so macOS APFS
 *  root snapshots (where `Used` only counts the sealed OS volume) report true container usage. */
export function parseDfOutput(stdout: string): ParsedDf | null {
  const lines = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line || line.startsWith("Filesystem")) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 5) continue;
    const totalKb = Number(parts[1]);
    const availKb = Number(parts[3]);
    if (!Number.isFinite(totalKb) || !Number.isFinite(availKb) || totalKb <= 0 || availKb < 0) continue;
    const totalGb = Number((totalKb / KIB_PER_GIB).toFixed(2));
    const availGb = Number((availKb / KIB_PER_GIB).toFixed(2));
    const usedKb = Math.max(0, totalKb - availKb);
    const usedPct = Number(Math.min(100, Math.max(0, (usedKb / totalKb) * 100)).toFixed(1));
    return { totalGb, availGb, usedPct };
  }
  return null;
}

const MOUNT_MARKER = "===MOUNT:";

/** Parse combined `hostname -s` + multiple `===MOUNT:<path>\n<df output>` sections from one SSH call. */
export function parseMultiMountProbe(stdout: string): { hostname: string; mounts: Record<string, ParsedDf> } | null {
  const lines = stdout.split(/\r?\n/);
  const firstLine = lines.find((l) => l.trim().length > 0)?.trim() ?? "";
  if (!firstLine || firstLine.startsWith(MOUNT_MARKER)) return null;
  const hostname = firstLine.replace(/\.local$/, "").toLowerCase();
  const mounts: Record<string, ParsedDf> = {};
  let currentMount: string | null = null;
  let chunk: string[] = [];
  const flush = (): void => {
    if (!currentMount) return;
    const parsed = parseDfOutput(chunk.join("\n"));
    if (parsed) mounts[currentMount] = parsed;
  };
  for (const raw of lines.slice(1)) {
    const trimmed = raw.trim();
    if (trimmed.startsWith(MOUNT_MARKER)) {
      flush();
      currentMount = trimmed.slice(MOUNT_MARKER.length).trim();
      chunk = [];
    } else if (currentMount) {
      chunk.push(raw);
    }
  }
  flush();
  return Object.keys(mounts).length > 0 ? { hostname, mounts } : null;
}

export interface ParsedSshConfig {
  hosts: string[];
  includes: string[];
}

const WILDCARD_RE = /[*?!]/;

function collectConcreteAliases(rest: string, seen: Set<string>, out: string[]): void {
  for (const alias of rest.split(/\s+/)) {
    if (!alias || WILDCARD_RE.test(alias) || seen.has(alias)) continue;
    seen.add(alias);
    out.push(alias);
  }
}

/** Parse concrete `Host` aliases and `Include` patterns from an OpenSSH config file. */
export function parseSshConfigText(text: string): ParsedSshConfig {
  const hosts: string[] = [];
  const includes: string[] = [];
  const seen = new Set<string>();
  for (const rawLine of text.split(/\r?\n/)) {
    const stripped = rawLine.replace(/#.*$/, "").trim();
    const match = /^([A-Za-z]+)\s+(.+)$/.exec(stripped);
    if (!match) continue;
    const keyword = (match[1] ?? "").toLowerCase();
    const rest = (match[2] ?? "").trim();
    if (keyword === "include") includes.push(...rest.split(/\s+/).filter(Boolean));
    else if (keyword === "host") collectConcreteAliases(rest, seen, hosts);
  }
  return { hosts, includes };
}

export interface LangSpec {
  name: string;
  lineComment?: string;
}

/** Single source of truth for SLOC language classification (also passed as JSON to remote SSH runners). */
export const SLOC_EXT_LANGS: Readonly<Record<string, LangSpec>> = {
  ".ts": { name: "TypeScript", lineComment: "//" },
  ".mts": { name: "TypeScript", lineComment: "//" },
  ".cts": { name: "TypeScript", lineComment: "//" },
  ".tsx": { name: "TypeScript", lineComment: "//" },
  ".js": { name: "JavaScript", lineComment: "//" },
  ".mjs": { name: "JavaScript", lineComment: "//" },
  ".cjs": { name: "JavaScript", lineComment: "//" },
  ".rs": { name: "Rust", lineComment: "//" },
  ".svelte": { name: "Svelte", lineComment: "//" },
  ".swift": { name: "Swift", lineComment: "//" },
  ".wgsl": { name: "Shaders", lineComment: "//" },
  ".metal": { name: "Shaders", lineComment: "//" },
  ".m": { name: "Obj-C", lineComment: "//" },
  ".mm": { name: "Obj-C", lineComment: "//" },
  ".h": { name: "Obj-C", lineComment: "//" },
  ".c": { name: "C", lineComment: "//" },
  ".css": { name: "CSS" },
  ".sh": { name: "Shell", lineComment: "#" },
  ".py": { name: "Python", lineComment: "#" },
};

export const SLOC_IGNORED_PATH_SOURCE =
  "(?:^|/)(?:vendor|node_modules|dist|out|build|target|pkg|fixtures|__snapshots__)/";
export const SLOC_IGNORED_FILE_SOURCE = "(?:\\.min\\.js|\\.d\\.ts|lock\\.yaml|package-lock\\.json|golden\\.json)$";

const IGNORED_PATH_RE = new RegExp(SLOC_IGNORED_PATH_SOURCE);
const IGNORED_FILE_RE = new RegExp(SLOC_IGNORED_FILE_SOURCE);

export function classifySourceFile(relPath: string): LangSpec | null {
  if (IGNORED_PATH_RE.test(relPath) || IGNORED_FILE_RE.test(relPath)) return null;
  const dot = relPath.lastIndexOf(".");
  if (dot < 0) return null;
  const ext = relPath.slice(dot).toLowerCase();
  return SLOC_EXT_LANGS[ext] ?? null;
}

function isBlockEnd(line: string): boolean {
  return line.includes("*/") || line.includes("-->");
}

function isSingleLineComment(line: string, spec: LangSpec): boolean {
  if (spec.lineComment && line.startsWith(spec.lineComment)) return true;
  return line.startsWith("*") && (spec.lineComment === "//" || spec.name === "CSS");
}

/** Count non-blank, non-comment-only source lines in a single file. */
export function countSourceLines(content: string, spec: LangSpec): number {
  let count = 0;
  let inBlock = false;
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (inBlock) {
      if (isBlockEnd(line)) inBlock = false;
      continue;
    }
    if (line.startsWith("/*") || line.startsWith("<!--")) {
      if (!isBlockEnd(line)) inBlock = true;
      continue;
    }
    if (!isSingleLineComment(line, spec)) count++;
  }
  return count;
}
