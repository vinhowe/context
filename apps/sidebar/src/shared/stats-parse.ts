// Pure parsers for `df -kP` disk output, Linux/macOS memory+swap probes, `~/.ssh/config` host discovery, and SLOC rules.

export interface ParsedDf {
  totalGb: number;
  availGb: number;
  usedPct: number;
}

export interface ParsedMemory {
  ramTotalGb: number;
  ramAvailGb: number;
  swapTotalGb: number;
  swapFreeGb: number;
  /** Combined RAM + swap totals and available headroom. */
  totalGb: number;
  availGb: number;
  usedPct: number;
}

const KIB_PER_GIB = 1024 * 1024;
const BYTES_PER_GIB = 1024 * 1024 * 1024;

function roundGb(gb: number): number {
  return Number(Math.max(0, gb).toFixed(2));
}

function buildParsedMemory(
  ramTotalGb: number,
  ramAvailGb: number,
  swapTotalGb: number,
  swapFreeGb: number,
): ParsedMemory {
  const rTotal = roundGb(ramTotalGb);
  const rAvail = roundGb(Math.min(rTotal, ramAvailGb));
  const sTotal = roundGb(swapTotalGb);
  const sFree = roundGb(Math.min(sTotal, swapFreeGb));
  const totalGb = roundGb(rTotal + sTotal);
  const availGb = roundGb(rAvail + sFree);
  const usedPct =
    totalGb > 0 ? Number(Math.min(100, Math.max(0, ((totalGb - availGb) / totalGb) * 100)).toFixed(1)) : 0;
  return { ramTotalGb: rTotal, ramAvailGb: rAvail, swapTotalGb: sTotal, swapFreeGb: sFree, totalGb, availGb, usedPct };
}

function parseSizeToGb(token: string): number {
  const m = /^([\d.]+)\s*([BKMGT])?/i.exec(token.trim());
  if (!m) return 0;
  const val = Number(m[1]);
  if (!Number.isFinite(val) || val < 0) return 0;
  const unit = (m[2] ?? "B").toUpperCase();
  const scale: Record<string, number> = { B: 1 / BYTES_PER_GIB, K: 1 / KIB_PER_GIB, M: 1 / 1024, G: 1, T: 1024 };
  return val * (scale[unit] ?? 0);
}

function parseKeyedInts(stdout: string, pattern: RegExp): Record<string, number> {
  const out: Record<string, number> = {};
  for (const line of stdout.split(/\r?\n/)) {
    const m = pattern.exec(line.trim());
    if (m?.[1] && m[2]) out[m[1].trim()] = Number(m[2]);
  }
  return out;
}

function parseLinuxMeminfo(stdout: string): ParsedMemory | null {
  const kb = parseKeyedInts(stdout, /^([A-Za-z0-9_()]+):\s+(\d+)\s+kB/i);
  const memTotal = kb.MemTotal ?? 0;
  if (memTotal <= 0) return null;
  const fallbackAvail = (kb.MemFree ?? 0) + (kb.Buffers ?? 0) + (kb.Cached ?? 0);
  const memAvail = kb.MemAvailable ?? fallbackAvail;
  return buildParsedMemory(
    memTotal / KIB_PER_GIB,
    memAvail / KIB_PER_GIB,
    (kb.SwapTotal ?? 0) / KIB_PER_GIB,
    (kb.SwapFree ?? 0) / KIB_PER_GIB,
  );
}

function parseDarwinSwap(stdout: string): { totalGb: number; freeGb: number } {
  const totalMatch = /total\s*=\s*([\d.]+\s*[BKMGT]?)/i.exec(stdout);
  const freeMatch = /free\s*=\s*([\d.]+\s*[BKMGT]?)/i.exec(stdout);
  return {
    totalGb: totalMatch?.[1] ? parseSizeToGb(totalMatch[1]) : 0,
    freeGb: freeMatch?.[1] ? parseSizeToGb(freeMatch[1]) : 0,
  };
}

function darwinAvailBytes(pages: Record<string, number>, totalBytes: number, pageSize: number): number {
  const anon = pages["Anonymous pages"];
  if (anon !== undefined) {
    const appPages = Math.max(0, anon - (pages["Pages purgeable"] ?? 0));
    const usedPages = appPages + (pages["Pages wired down"] ?? 0) + (pages["Pages occupied by compressor"] ?? 0);
    return Math.max(0, totalBytes - usedPages * pageSize);
  }
  const freePages = (pages["Pages free"] ?? 0) + (pages["Pages inactive"] ?? 0) + (pages["Pages speculative"] ?? 0);
  return freePages * pageSize;
}

function parseDarwinVmStat(stdout: string): ParsedMemory | null {
  const totalBytes = Number(/MEMSIZE:\s*(\d+)/.exec(stdout)?.[1] ?? 0);
  const pageSize = Number(/page size of (\d+) bytes/i.exec(stdout)?.[1] ?? 0);
  if (totalBytes <= 0 || pageSize <= 0) return null;
  const pages = parseKeyedInts(stdout, /^([^:]+):\s+(\d+)\.?$/);
  const ramAvailBytes = darwinAvailBytes(pages, totalBytes, pageSize);
  const swap = parseDarwinSwap(stdout);
  return buildParsedMemory(totalBytes / BYTES_PER_GIB, ramAvailBytes / BYTES_PER_GIB, swap.totalGb, swap.freeGb);
}

/** Parse memory + swap from Linux `/proc/meminfo` or macOS `MEMSIZE` + `vm.swapusage` + `vm_stat`. */
export function parseMemOutput(stdout: string): ParsedMemory | null {
  if (stdout.includes("MemTotal:")) return parseLinuxMeminfo(stdout);
  if (stdout.includes("MEMSIZE:")) return parseDarwinVmStat(stdout);
  return null;
}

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
const MEM_MARKER = "===MEM";

export interface ParsedHostProbe {
  hostname: string;
  mounts: Record<string, ParsedDf>;
  memory: ParsedMemory | null;
}

type ProbeSection = { kind: "mount"; path: string } | { kind: "mem" };

function parseSectionMarker(trimmed: string): ProbeSection | null {
  if (trimmed.startsWith(MOUNT_MARKER)) return { kind: "mount", path: trimmed.slice(MOUNT_MARKER.length).trim() };
  return trimmed === MEM_MARKER ? { kind: "mem" } : null;
}

/** Parse combined `hostname -s`, `===MOUNT:<path>` sections, and optional `===MEM` section from one SSH call. */
export function parseMultiMountProbe(stdout: string): ParsedHostProbe | null {
  const lines = stdout.split(/\r?\n/);
  const firstLine = lines.find((l) => l.trim().length > 0)?.trim() ?? "";
  if (!firstLine || parseSectionMarker(firstLine)) return null;
  const hostname = firstLine.replace(/\.local$/, "").toLowerCase();
  const state: { mounts: Record<string, ParsedDf>; memory: ParsedMemory | null } = { mounts: {}, memory: null };
  let section: ProbeSection | null = null;
  let chunk: string[] = [];
  const flush = (): void => {
    if (!section) return;
    const text = chunk.join("\n");
    if (section.kind === "mount") {
      const parsed = parseDfOutput(text);
      if (parsed) state.mounts[section.path] = parsed;
    } else {
      state.memory = parseMemOutput(text);
    }
  };
  for (const raw of lines.slice(1)) {
    const marker = parseSectionMarker(raw.trim());
    if (marker) {
      flush();
      section = marker;
      chunk = [];
    } else if (section) {
      chunk.push(raw);
    }
  }
  flush();
  return Object.keys(state.mounts).length > 0 || state.memory !== null ? { hostname, ...state } : null;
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
