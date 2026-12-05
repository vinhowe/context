// Commit-gated repository SLOC collector (local or over SSH for any configured repo target).
// Checks `main` (falling back to `HEAD`) commit SHA first; skips file scanning when unchanged.
// Uses the shared extension/ignore spec from `$shared/stats-parse` as the single source of truth.
import { execFile } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import {
  recordCommitSlocSample,
  repoTargetId,
  repoTargetLabel,
  type RepoTargetConfig,
  type SlocLang,
  type SlocReport,
} from "$shared/stats";
import {
  classifySourceFile,
  countSourceLines,
  SLOC_EXT_LANGS,
  SLOC_IGNORED_FILE_SOURCE,
  SLOC_IGNORED_PATH_SOURCE,
} from "$shared/stats-parse";

const execFileAsync = promisify(execFile);
const SLOC_TIMEOUT_MS = 8_000;
const MAX_FILE_BYTES = 512 * 1024;

interface SlocMeasurement {
  sha: string;
  total: number;
  files: number;
  languages: SlocLang[];
}

function expandHome(p: string): string {
  return p.startsWith("~/") ? join(homedir(), p.slice(2)) : p;
}

function summarizeLangMap(map: Map<string, { files: number; lines: number }>): {
  total: number;
  files: number;
  languages: SlocLang[];
} {
  let total = 0;
  let files = 0;
  const languages: SlocLang[] = [];
  for (const [name, entry] of map.entries()) {
    if (entry.lines <= 0) continue;
    total += entry.lines;
    files += entry.files;
    languages.push({ name, files: entry.files, lines: entry.lines });
  }
  languages.sort((a, b) => b.lines - a.lines);
  return { total, files, languages };
}

function countFilesInRoot(
  root: string,
  relPaths: readonly string[],
): { total: number; files: number; languages: SlocLang[] } {
  const byLang = new Map<string, { files: number; lines: number }>();
  for (const rel of relPaths) {
    const spec = classifySourceFile(rel);
    if (!spec) continue;
    const full = join(root, rel);
    try {
      const st = statSync(full);
      if (!st.isFile() || st.size > MAX_FILE_BYTES) continue;
      const lines = countSourceLines(readFileSync(full, "utf8"), spec);
      const cur = byLang.get(spec.name) ?? { files: 0, lines: 0 };
      cur.files += 1;
      cur.lines += lines;
      byLang.set(spec.name, cur);
    } catch {
      // Skip unreadable or deleted tracked files.
    }
  }
  return summarizeLangMap(byLang);
}

async function resolveLocalSha(repoDir: string): Promise<string | null> {
  for (const ref of ["main", "HEAD"]) {
    try {
      const { stdout } = await execFileAsync("git", ["-C", repoDir, "rev-parse", "--verify", ref], {
        timeout: SLOC_TIMEOUT_MS,
      });
      const sha = stdout.trim();
      if (sha) return sha;
    } catch {
      // Try next ref.
    }
  }
  return null;
}

async function measureLocalRepo(repoPath: string, prevSha?: string): Promise<SlocMeasurement | "unchanged" | null> {
  const dir = resolve(expandHome(repoPath));
  const sha = await resolveLocalSha(dir);
  if (!sha) return null;
  if (prevSha && sha === prevSha) return "unchanged";
  const { stdout } = await execFileAsync("git", ["-C", dir, "ls-files"], {
    timeout: SLOC_TIMEOUT_MS,
    maxBuffer: 16 * 1024 * 1024,
  });
  const summary = countFilesInRoot(dir, stdout.split(/\r?\n/).filter(Boolean));
  return { sha, ...summary };
}

/** Remote runner fed the shared spec JSON from `$shared/stats-parse` via argv (single source of truth). */
const REMOTE_SLOC_RUNNER = `
const fs = require("node:fs");
const cp = require("node:child_process");
const path = require("node:path");
const cfg = JSON.parse(process.argv[1]);
const root = path.resolve(cfg.path.replace(/^~(?=$|\\/)/, process.env.HOME || ""));
let sha = "";
for (const ref of ["main", "HEAD"]) {
  try { sha = cp.execFileSync("git", ["-C", root, "rev-parse", "--verify", ref], { encoding: "utf8" }).trim(); if (sha) break; } catch {}
}
if (!sha) { console.log(JSON.stringify({ err: "not_git" })); process.exit(0); }
if (cfg.prevSha && sha === cfg.prevSha) { console.log(JSON.stringify({ unchanged: true, sha })); process.exit(0); }
const skipPath = new RegExp(cfg.skipPath);
const skipFile = new RegExp(cfg.skipFile);
const tracked = cp.execFileSync("git", ["-C", root, "ls-files"], { encoding: "utf8", maxBuffer: 16e6 }).split(/\\r?\\n/).filter(Boolean);
const byLang = Object.create(null);
for (const rel of tracked) {
  if (skipPath.test(rel) || skipFile.test(rel)) continue;
  const spec = cfg.exts[path.extname(rel).toLowerCase()];
  if (!spec) continue;
  const full = path.join(root, rel);
  let st; try { st = fs.statSync(full); } catch { continue; }
  if (!st.isFile() || st.size > 524288) continue;
  let txt; try { txt = fs.readFileSync(full, "utf8"); } catch { continue; }
  let n = 0, blk = false;
  for (const r of txt.split(/\\r?\\n/)) {
    const l = r.trim();
    if (!l) continue;
    if (blk) { if (l.includes("*/") || l.includes("-->")) blk = false; continue; }
    if (l.startsWith("/*") || l.startsWith("<!--")) { if (!l.includes("*/") && !l.includes("-->")) blk = true; continue; }
    if (spec.lineComment && l.startsWith(spec.lineComment)) continue;
    if (l.startsWith("*") && (spec.lineComment === "//" || spec.name === "CSS")) continue;
    n++;
  }
  const cur = byLang[spec.name] || (byLang[spec.name] = { name: spec.name, files: 0, lines: 0 });
  cur.files++; cur.lines += n;
}
const languages = Object.values(byLang).filter((x) => x.lines > 0).sort((a, b) => b.lines - a.lines);
console.log(JSON.stringify({ sha, languages }));
`.trim();

function parseLangEntry(item: unknown): SlocLang | null {
  if (!item || typeof item !== "object") return null;
  const r = item as { name?: unknown; files?: unknown; lines?: unknown };
  if (typeof r.name !== "string" || typeof r.files !== "number" || typeof r.lines !== "number") return null;
  return { name: r.name, files: r.files, lines: r.lines };
}

function parseRemotePayload(stdout: string): SlocMeasurement | "unchanged" | null {
  try {
    const raw = JSON.parse(stdout.trim()) as { unchanged?: unknown; sha?: unknown; languages?: unknown };
    if (raw.unchanged === true) return "unchanged";
    if (typeof raw.sha !== "string" || !Array.isArray(raw.languages)) return null;
    const languages = raw.languages.map(parseLangEntry).filter((x): x is SlocLang => x !== null);
    const total = languages.reduce((sum, l) => sum + l.lines, 0);
    const files = languages.reduce((sum, l) => sum + l.files, 0);
    return { sha: raw.sha, total, files, languages };
  } catch {
    return null;
  }
}

async function measureRemoteRepo(
  host: string,
  repoPath: string,
  prevSha?: string,
): Promise<SlocMeasurement | "unchanged" | null> {
  const runnerB64 = Buffer.from(REMOTE_SLOC_RUNNER, "utf8").toString("base64");
  const payloadB64 = Buffer.from(
    JSON.stringify({
      path: repoPath,
      prevSha: prevSha ?? "",
      exts: SLOC_EXT_LANGS,
      skipPath: SLOC_IGNORED_PATH_SOURCE,
      skipFile: SLOC_IGNORED_FILE_SOURCE,
    }),
    "utf8",
  ).toString("base64");
  const cmd = `node -e "$(printf '%s' '${runnerB64}' | base64 -d)" "$(printf '%s' '${payloadB64}' | base64 -d)"`;
  const { stdout } = await execFileAsync(
    "ssh",
    [
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=3",
      "-o",
      "RequestTTY=no",
      "-o",
      "RemoteCommand=none",
      "-T",
      "-n",
      host,
      cmd,
    ],
    { timeout: SLOC_TIMEOUT_MS, killSignal: "SIGKILL", maxBuffer: 8 * 1024 * 1024 },
  );
  return parseRemotePayload(stdout);
}

interface RepoMeta {
  id: string;
  host: string;
  path: string;
  repo: string;
  source: "local" | "ssh";
  now: number;
}

function buildOkReport(meta: RepoMeta, res: SlocMeasurement, prev?: SlocReport): SlocReport {
  const samples = recordCommitSlocSample(prev?.samples ?? [], { at: meta.now, total: res.total, sha: res.sha });
  return {
    id: meta.id,
    host: meta.host,
    path: meta.path,
    repo: meta.repo,
    source: meta.source,
    status: "ok",
    sha: res.sha,
    total: res.total,
    files: res.files,
    languages: res.languages,
    samples,
    updatedAt: meta.now,
  };
}

function buildOfflineReport(meta: RepoMeta, prev?: SlocReport): SlocReport {
  const error = meta.source === "ssh" ? "SSH or git repo unreachable" : "Git repo not found";
  const base = prev ?? { total: 0, files: 0, languages: [], samples: [] };
  return { ...base, ...meta, status: "offline", error, updatedAt: meta.now };
}

async function runMeasurement(source: "local" | "ssh", target: RepoTargetConfig, prevSha?: string) {
  try {
    return source === "local"
      ? await measureLocalRepo(target.path, prevSha)
      : await measureRemoteRepo(target.host, target.path, prevSha);
  } catch {
    return null;
  }
}

/** Measure a single configured repo target, skipping file scanning if its `main`/`HEAD` commit SHA
 *  has not changed since `prev`. Records real commit-keyed SLOC samples without fabricating history. */
export async function collectRepoSloc(target: RepoTargetConfig, prev?: SlocReport): Promise<SlocReport> {
  const source: "local" | "ssh" = target.host === "local" ? "local" : "ssh";
  const meta: RepoMeta = {
    id: repoTargetId(target.host, target.path),
    host: target.host,
    path: target.path,
    repo: repoTargetLabel(target.path, target.label),
    source,
    now: Date.now(),
  };
  const prevSha = prev?.status === "ok" ? prev.sha : undefined;
  const res = await runMeasurement(source, target, prevSha);
  if (res === "unchanged" && prev) return { ...prev, ...meta, updatedAt: meta.now };
  if (res && res !== "unchanged") return buildOkReport(meta, res, prev);
  return buildOfflineReport(meta, prev);
}
