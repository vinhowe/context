// Complexity and size limits, fast enough to run after every edit and before every commit
// (wired up in .claude/settings.json and .githooks/pre-commit).
//
//   node scripts/check-size.ts [files…]   working-tree files (default: everything changed vs HEAD)
//   node scripts/check-size.ts --staged   what's staged, as staged (the pre-commit hook)
//   node scripts/check-size.ts --all      every source file, no ratchet (a report, not a gate)
//
// Limits: oxlint for function-level rules (.oxlintrc.size.json: complexity, lines per function,
// depth, params), and a line counter here for whole-file size (code lines only: blank and comment
// lines don't count; .svelte counts markup too; Objective-C, Rust, and Swift get the file limit).
//
// It's a ratchet: only violations that are new or worse than in HEAD fail, so touching an old,
// oversized file never blocks an unrelated fix, but nothing gets bigger or more tangled.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, relative, resolve } from "node:path";
import { runSizeHook } from "./check-size-hook.ts";

const ROOT = resolve(import.meta.dirname, "..");
const OXLINT = join(ROOT, "node_modules/.bin/oxlint");
const CONFIG = join(ROOT, ".oxlintrc.size.json");
const FILE_LIMIT = 450;
const TEST_FILE_LIMIT = 500;
const OVERFLOW_NAME_RE = /^scripts\/.*-[b-z](?:\.test)?\.[mc]?[jt]s$/;
const REMEDIATION =
  "extract a cohesive domain module, .svelte.ts state controller, or Rust core primitive — never slice into getter/setter callback bags or -b/-c overflow files";
const LINTED = new Set([".ts", ".mts", ".cts", ".svelte", ".js", ".mjs", ".cjs"]);
const COUNTED = new Set([...LINTED, ".m", ".rs", ".swift"]);
const SKIP = [
  /(^|\/)node_modules\//,
  /(^|\/)(dist|out|build|target|vendor|\.svelte-kit|\.svelte-check)\//,
  /\.d\.ts$/,
  /\/components\/ui\//,
  /\.timestamp-\d+/,
];

interface Problem {
  file: string;
  line: number;
  rule: string;
  /** What it's about (a function name, or the file), so HEAD and now can be matched up. */
  subject: string;
  value: number;
  limit: number;
  message: string;
}

const git = (...args: string[]): string =>
  execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "ignore"] });

export function wanted(path: string): boolean {
  return COUNTED.has(extname(path)) && !SKIP.some((re) => re.test(path));
}

/** Code lines: not blank, not only a comment. */
export function codeLines(text: string, ext: string): number {
  let n = 0;
  let block: "*/" | "-->" | null = null;
  for (const raw of text.split("\n")) {
    let line = raw.trim();
    let code = false;
    while (line) {
      if (block) {
        const end = line.indexOf(block);
        if (end < 0) break;
        line = line.slice(end + block.length).trim();
        block = null;
        continue;
      }
      if (line.startsWith("//")) break;
      if (line.startsWith("/*")) {
        block = "*/";
        line = line.slice(2);
        continue;
      }
      if (ext === ".svelte" && line.startsWith("<!--")) {
        block = "-->";
        line = line.slice(4);
        continue;
      }
      code = true;
      break;
    }
    if (code) n++;
  }
  return n;
}

const TEST_PATH_RE =
  /\.test\.[mc]?ts$|(^|\/)tests\/.*\.rs$|(^|\/)tests?\.rs$|_tests?\.rs$|(^|\/)Tests\/.*\.swift$|Tests?\.swift$/;
const isTest = (path: string) => TEST_PATH_RE.test(path);

export function fileProblems(path: string, text: string): Problem[] {
  const found: Problem[] = [];
  if (OVERFLOW_NAME_RE.test(path)) {
    found.push({
      file: path,
      line: 1,
      rule: "overflow-filename",
      subject: "filename",
      value: 1,
      limit: 0,
      message: "arbitrary -b/-c overflow filename; name modules by domain responsibility instead",
    });
  }
  const limit = isTest(path) ? TEST_FILE_LIMIT : FILE_LIMIT;
  const value = codeLines(text, extname(path));
  if (value > limit) {
    found.push({
      file: path,
      line: 1,
      rule: "file-size",
      subject: "file",
      value,
      limit,
      message: `${value} code lines (max ${limit})`,
    });
  }
  return found;
}

interface OxDiagnostic {
  message: string;
  code: string;
  filename: string;
  labels?: { span: { line: number } }[];
}

function toProblem(d: OxDiagnostic, file: string): Problem {
  const nums = [...d.message.matchAll(/\d+/g)].map((m) => Number(m[0]));
  return {
    file,
    line: d.labels?.[0]?.span.line ?? 1,
    rule: d.code.replace(/^eslint\(|\)$/g, ""),
    subject: /[`']([^`']+)[`']/.exec(d.message)?.[1] ?? "(anonymous)",
    value: nums[0] ?? 0,
    limit: nums[1] ?? 0,
    message: d.message,
  };
}

/** One version of one file: the path it's reported under, and its text. */
interface Version {
  path: string;
  text: string;
}

/** Problems for several sets of versions (say, HEAD's and the working tree's), from one scratch
 *  copy and a single oxlint run: starting oxlint is most of the cost. */
function problemsOf(sets: Version[][]): Problem[][] {
  const dir = mkdtempSync(join(tmpdir(), "check-size-"));
  try {
    const linted: string[] = [];
    sets.forEach((set, i) => {
      for (const v of set) {
        const at = join(String(i), v.path);
        mkdirSync(dirname(join(dir, at)), { recursive: true });
        writeFileSync(join(dir, at), v.text);
        if (LINTED.has(extname(v.path))) linted.push(at);
      }
    });
    const found = sets.map((set) => set.flatMap((v) => fileProblems(v.path, v.text)));
    for (const d of oxlint(dir, linted)) {
      const [i, ...rest] = relative(dir, resolve(dir, d.filename)).split("/");
      found[Number(i)]?.push(toProblem(d, rest.join("/")));
    }
    return found;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function oxlint(dir: string, files: string[]): OxDiagnostic[] {
  if (!files.length) return [];
  let out: string;
  try {
    out = execFileSync(OXLINT, ["-c", CONFIG, "-f", "json", ...files], {
      cwd: dir,
      encoding: "utf8",
      maxBuffer: 64 << 20,
    });
  } catch (e) {
    out = (e as { stdout?: string }).stdout ?? ""; // non-zero exit when it finds something
  }
  return (JSON.parse(out) as { diagnostics: OxDiagnostic[] }).diagnostics;
}

// ---- HEAD's problems, cached by blob: HEAD rarely changes between edits, so usually only the
// edited file is linted. The key includes the limits, so changing one never serves stale results.

const CACHE = join(ROOT, "node_modules/.cache/check-size");
const FINGERPRINT = createHash("sha1")
  .update(readFileSync(CONFIG))
  .update(`${String(FILE_LIMIT)},${String(TEST_FILE_LIMIT)},${readFileSync(import.meta.filename, "utf8")}`)
  .digest("hex")
  .slice(0, 12);

function refBlobs(paths: string[], ref: string): Map<string, string> {
  const alias = (p: string) => (p.endsWith(".ts") ? [".js", ".mjs", ".cjs"].map((ext) => p.replace(/\.ts$/, ext)) : []);
  const listed = new Map<string, string>();
  for (const line of git("ls-tree", ref, "--", ...paths.flatMap((p) => [p, ...alias(p)])).split("\n")) {
    const m = /^\S+ blob (\S+)\t(.+)$/.exec(line);
    if (m?.[1] && m[2]) listed.set(m[2], m[1]);
  }
  const blobs = new Map<string, string>();
  for (const p of paths) {
    const blob = [p, ...alias(p)].map((c) => listed.get(c)).find(Boolean);
    if (blob) blobs.set(p, blob);
  }
  return blobs;
}

function hasMergeHead(): boolean {
  try {
    git("rev-parse", "--verify", "-q", "MERGE_HEAD");
    return true;
  } catch {
    return false;
  }
}

const cacheFile = (blob: string, path: string) => join(CACHE, `${FINGERPRINT}-${blob}${extname(path)}.json`);

function cached(blob: string, path: string): Problem[] | null {
  try {
    const found = JSON.parse(readFileSync(cacheFile(blob, path), "utf8")) as Problem[];
    return found.map((p) => ({ ...p, file: path }));
  } catch {
    return null;
  }
}

function remember(blob: string, path: string, found: Problem[]): void {
  try {
    mkdirSync(CACHE, { recursive: true });
    writeFileSync(cacheFile(blob, path), JSON.stringify(found));
  } catch {
    /* a cache, nothing more */
  }
}
const fromIndex = (p: string): string | null => {
  try {
    return git("show", `:${p}`);
  } catch {
    return null;
  }
};
const fromDisk = (p: string): string | null => (existsSync(join(ROOT, p)) ? readFileSync(join(ROOT, p), "utf8") : null);

/** What's new or worse than before: per file, rule and subject, compare the worst value. */
export function ratchet(before: Problem[], after: Problem[]): Problem[] {
  const key = (p: Problem) => `${p.file}\0${p.rule}\0${p.subject}`;
  const worst = new Map<string, number[]>();
  for (const p of before)
    worst.set(
      key(p),
      [...(worst.get(key(p)) ?? []), p.value].sort((a, b) => b - a),
    );
  return after.filter((p) => {
    const v = worst.get(key(p))?.shift(); // match each "after" against one "before" of the same subject
    return v === undefined || p.value > v;
  });
}

function changedFiles(): string[] {
  const tracked = git("diff", "--name-only", "HEAD").split("\n");
  const untracked = git("ls-files", "--others", "--exclude-standard").split("\n");
  return [...tracked, ...untracked].filter(Boolean);
}

type Mode = "all" | "staged" | "files";

function pathsFor(mode: Mode, args: string[]): string[] {
  const list =
    mode === "all"
      ? git("ls-files").split("\n")
      : mode === "staged"
        ? git("diff", "--cached", "--name-only", "--diff-filter=ACMR").split("\n")
        : args.length
          ? args.map((a) => relative(ROOT, resolve(a)))
          : changedFiles();
  return list.filter((p) => p && !p.startsWith("..") && wanted(p));
}

function versions(paths: string[], read: (p: string) => string | null): Version[] {
  return paths.flatMap((path) => {
    const text = read(path);
    return text === null ? [] : [{ path, text }];
  });
}

function baselineForRef(paths: string[], ref: string): Problem[] {
  const blobs = refBlobs(paths, ref);
  const before: Problem[] = [];
  const misses: Version[] = [];
  for (const [path, blob] of blobs) {
    const hit = cached(blob, path);
    if (hit) before.push(...hit);
    else misses.push({ path, text: git("cat-file", "blob", blob) });
  }
  const [missed = []] = misses.length ? problemsOf([misses]) : [[]];
  for (const v of misses) {
    const blob = blobs.get(v.path);
    if (blob)
      remember(
        blob,
        v.path,
        missed.filter((p) => p.file === v.path),
      );
  }
  return [...before, ...missed];
}

/** Problems now, and HEAD's problems for the same files (from the cache where it can). */
function nowAndBefore(paths: string[], now: Version[]): [Problem[], Problem[]] {
  const [found = []] = problemsOf([now]);
  return [found, baselineForRef(paths, "HEAD")];
}

const RUSTFMT_CONFIG = join(ROOT, "rustfmt.toml");

function formatRust(text: string): string | null {
  try {
    const args = existsSync(RUSTFMT_CONFIG) ? ["--config-path", RUSTFMT_CONFIG] : ["--edition", "2024"];
    return execFileSync("rustfmt", args, {
      cwd: ROOT,
      input: text,
      encoding: "utf8",
      maxBuffer: 64 << 20,
      stdio: ["pipe", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

/** What still looks worse when HEAD is formatted first. Wrapping a long line adds lines without
 *  making anything bigger or more tangled, so the baseline is HEAD as Prettier/rustfmt would have it.
 *  Prettier is loaded only when something looks worse, so the usual path stays fast. */
async function worseThanFormattedHead(worse: Problem[], found: Problem[]): Promise<Problem[]> {
  const files = new Set(worse.map((p) => p.file));
  if (!files.size) return worse;
  const prettier = await import("prettier");
  const formatted: Version[] = [];
  for (const [path, blob] of refBlobs([...files], "HEAD")) {
    const raw = git("cat-file", "blob", blob);
    let text: string | null;
    if (path.endsWith(".rs")) {
      text = formatRust(raw);
    } else {
      const file = join(ROOT, path);
      const options = { ...(await prettier.resolveConfig(file)), filepath: file };
      text = await prettier.format(raw, options).catch(() => null);
    }
    if (text !== null) formatted.push({ path, text });
  }
  const unformattable = worse.filter((p) => !formatted.some((v) => v.path === p.file));
  const [baseline = []] = problemsOf([formatted]);
  const rest = ratchet(
    baseline,
    found.filter((p) => formatted.some((v) => v.path === p.file)),
  );
  // Only what looked worse to begin with: the formatted baseline excuses, it never accuses.
  return [...unformattable, ...rest.filter((p) => worse.includes(p))];
}

/** Problems to report: everything (--all), or what's new or worse than HEAD. */
async function check(mode: Mode, args: string[]): Promise<Problem[]> {
  const paths = pathsFor(mode, args);
  if (!paths.length) return [];
  const now = versions(paths, mode === "staged" ? fromIndex : fromDisk);
  const byPlace = (a: Problem, b: Problem) => a.file.localeCompare(b.file) || a.line - b.line;
  if (mode === "all") return (problemsOf([now])[0] ?? []).sort(byPlace);
  const [found, before] = nowAndBefore(paths, now);
  let worse = await worseThanFormattedHead(ratchet(before, found), found);
  if (worse.length && hasMergeHead()) {
    const mergeFiles = [...new Set(worse.map((p) => p.file))];
    worse = ratchet(baselineForRef(mergeFiles, "MERGE_HEAD"), worse);
  }
  return worse.sort(byPlace);
}

export function formatProblems(found: readonly Problem[], mode: Mode): string {
  const lead =
    mode === "all" ? `${found.length} over the limits:` : `${found.length} new or worse than HEAD (${REMEDIATION}):`;
  return [lead, ...found.map((p) => `  ${p.file}:${p.line}  ${p.rule}  ${p.message}`)].join("\n");
}

function report(found: readonly Problem[], mode: Mode): void {
  console.error(formatProblems(found, mode));
}

async function main(argv: string[]): Promise<number> {
  const hookArg = argv.find((a) => a.startsWith("--hook="));
  if (hookArg) {
    return runSizeHook(
      hookArg.slice("--hook=".length),
      (args) => check("files", args),
      (found) => formatProblems(found, "files"),
    );
  }
  const mode: Mode = argv.includes("--all") ? "all" : argv.includes("--staged") ? "staged" : "files";
  const found = await check(
    mode,
    argv.filter((a) => !a.startsWith("--")),
  );
  if (!found.length) return 0;
  report(found, mode);
  return 1;
}

if (process.argv[1] === import.meta.filename) process.exitCode = await main(process.argv.slice(2));
