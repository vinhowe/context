// Repository SLOC collector for the sidebar micro dashboard.
// Prefers a local git checkout when present; on photon (synced without `.git`), queries the
// canonical `~/dev/note-agent` git repo on `neutron` over non-interactive SSH.
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import type { SlocLang, SlocReport, SlocSample } from "$shared/stats";
import { classifySourceFile, countSourceLines, reconstructSlocHistory } from "$shared/stats-parse";

const execFileAsync = promisify(execFile);
const SLOC_TIMEOUT_MS = 8_000;
const MAX_FILE_BYTES = 512 * 1024;
const SKIP_DIRS = new Set(["node_modules", "vendor", ".git", "out", "out.next", "dist", "build", "target", "pkg"]);

export interface SlocCollectOptions {
  readonly appPath: string;
  readonly sshHost?: string;
  readonly remoteRepoDir?: string;
}

/** Find a local git repository root by walking up from `appPath`, or checking `~/dev/note-agent`. */
function findLocalGitRepo(appPath: string): string | null {
  let cur = resolve(appPath);
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(cur, ".git"))) return cur;
    const parent = resolve(cur, "..");
    if (parent === cur) break;
    cur = parent;
  }
  const fallback = join(homedir(), "dev", "note-agent");
  return existsSync(join(fallback, ".git")) ? fallback : null;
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
): {
  total: number;
  files: number;
  languages: SlocLang[];
} {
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

async function collectLocalGitSloc(repoDir: string, now: number): Promise<SlocReport> {
  const { stdout: lsOut } = await execFileAsync("git", ["-C", repoDir, "ls-files"], {
    timeout: SLOC_TIMEOUT_MS,
    maxBuffer: 16 * 1024 * 1024,
  });
  const tracked = lsOut.split(/\r?\n/).filter(Boolean);
  const summary = countFilesInRoot(repoDir, tracked);
  let samples: SlocSample[] = [{ at: now, total: summary.total }];
  try {
    const { stdout: logOut } = await execFileAsync(
      "git",
      ["-C", repoDir, "log", "-n", "20", "--numstat", "--format=@@@%ct"],
      { timeout: SLOC_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 },
    );
    samples = reconstructSlocHistory(summary.total, now, logOut, 18);
  } catch {
    // Keep single-point fallback if git log fails.
  }
  return {
    repo: basename(repoDir),
    source: "local",
    status: "ok",
    total: summary.total,
    files: summary.files,
    languages: summary.languages,
    samples,
    updatedAt: now,
  };
}

/** Remote node one-liner run over SSH on `neutron` against `~/dev/note-agent`: outputs compact JSON. */
const REMOTE_SLOC_SCRIPT = `
const fs = require("node:fs");
const cp = require("node:child_process");
const path = require("node:path");
const root = path.resolve(process.argv[1].replace(/^~(?=$|\\/)/, process.env.HOME || ""));
const EXTS = {
  ".ts": ["TypeScript", "//"], ".mts": ["TypeScript", "//"], ".cts": ["TypeScript", "//"], ".tsx": ["TypeScript", "//"],
  ".js": ["JavaScript", "//"], ".mjs": ["JavaScript", "//"], ".cjs": ["JavaScript", "//"],
  ".rs": ["Rust", "//"], ".svelte": ["Svelte", "//"], ".swift": ["Swift", "//"],
  ".wgsl": ["Shaders", "//"], ".metal": ["Shaders", "//"],
  ".m": ["Obj-C", "//"], ".mm": ["Obj-C", "//"], ".h": ["Obj-C", "//"], ".c": ["C", "//"],
  ".css": ["CSS", ""], ".sh": ["Shell", "#"], ".py": ["Python", "#"]
};
const skipPath = /(?:^|\\/)(?:vendor|node_modules|dist|out|build|target|pkg|fixtures|__snapshots__)\\//;
const skipFile = /(?:\\.min\\.js|\\.d\\.ts|lock\\.yaml|package-lock\\.json|golden\\.json)$/;
const tracked = cp.execFileSync("git", ["-C", root, "ls-files"], { encoding: "utf8", maxBuffer: 16e6 }).split(/\\r?\\n/).filter(Boolean);
const byLang = Object.create(null);
for (const rel of tracked) {
  if (skipPath.test(rel) || skipFile.test(rel)) continue;
  const spec = EXTS[path.extname(rel).toLowerCase()];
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
    if (spec[1] && l.startsWith(spec[1])) continue;
    if (l.startsWith("*") && (spec[1] === "//" || spec[0] === "CSS")) continue;
    n++;
  }
  const cur = byLang[spec[0]] || (byLang[spec[0]] = { name: spec[0], files: 0, lines: 0 });
  cur.files++; cur.lines += n;
}
let log = "";
try { log = cp.execFileSync("git", ["-C", root, "log", "-n", "20", "--numstat", "--format=@@@%ct"], { encoding: "utf8", maxBuffer: 8e6 }); } catch {}
const languages = Object.values(byLang).filter((x) => x.lines > 0).sort((a, b) => b.lines - a.lines);
console.log(JSON.stringify({ repo: path.basename(root), languages, log }));
`.trim();

function parseLangEntry(item: unknown): SlocLang | null {
  if (!item || typeof item !== "object") return null;
  const r = item as { name?: unknown; files?: unknown; lines?: unknown };
  if (typeof r.name !== "string" || typeof r.files !== "number" || typeof r.lines !== "number") return null;
  return { name: r.name, files: r.files, lines: r.lines };
}

function parseRemoteSlocPayload(stdout: string, now: number): SlocReport | null {
  try {
    const raw = JSON.parse(stdout.trim()) as { repo?: unknown; languages?: unknown; log?: unknown };
    if (typeof raw.repo !== "string" || !Array.isArray(raw.languages)) return null;
    const languages = raw.languages.map(parseLangEntry).filter((x): x is SlocLang => x !== null);
    const total = languages.reduce((sum, l) => sum + l.lines, 0);
    const files = languages.reduce((sum, l) => sum + l.files, 0);
    const logText = typeof raw.log === "string" ? raw.log : "";
    const samples = logText ? reconstructSlocHistory(total, now, logText, 18) : [{ at: now, total }];
    return { repo: raw.repo, source: "ssh", status: "ok", total, files, languages, samples, updatedAt: now };
  } catch {
    return null;
  }
}

async function collectRemoteGitSloc(host: string, remoteRepoDir: string, now: number): Promise<SlocReport | null> {
  const b64 = Buffer.from(REMOTE_SLOC_SCRIPT, "utf8").toString("base64");
  const remoteCmd = `node -e "$(printf '%s' '${b64}' | base64 -d)" '${remoteRepoDir}'`;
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
      remoteCmd,
    ],
    { timeout: SLOC_TIMEOUT_MS, killSignal: "SIGKILL", maxBuffer: 8 * 1024 * 1024 },
  );
  return parseRemoteSlocPayload(stdout, now);
}

function walkLocalDir(root: string, dir: string, out: string[]): void {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkLocalDir(root, full, out);
    else if (entry.isFile()) out.push(relative(root, full));
  }
}

function collectLocalWalkSloc(repoDir: string, now: number): SlocReport {
  const files: string[] = [];
  walkLocalDir(repoDir, repoDir, files);
  const summary = countFilesInRoot(repoDir, files);
  return {
    repo: basename(repoDir),
    source: "local",
    status: "ok",
    total: summary.total,
    files: summary.files,
    languages: summary.languages,
    samples: [{ at: now, total: summary.total }],
    updatedAt: now,
  };
}

export async function collectSlocReport(opts: SlocCollectOptions): Promise<SlocReport> {
  const now = Date.now();
  const localGit = findLocalGitRepo(opts.appPath);
  if (localGit) {
    try {
      return await collectLocalGitSloc(localGit, now);
    } catch {
      // Fall through to remote or local walk.
    }
  }
  if (opts.sshHost) {
    const remoteDir = opts.remoteRepoDir ?? "~/dev/note-agent";
    try {
      const remote = await collectRemoteGitSloc(opts.sshHost, remoteDir, now);
      if (remote) return remote;
    } catch {
      // Fall through to local synced directory walk if offline.
    }
  }
  const syncedDir = join(homedir(), "dev", "note-agent");
  if (existsSync(syncedDir)) return collectLocalWalkSloc(syncedDir, now);
  return {
    repo: "note-agent",
    source: "ssh",
    status: "offline",
    error: "Repository unreachable",
    total: 0,
    files: 0,
    languages: [],
    samples: [],
    updatedAt: now,
  };
}
