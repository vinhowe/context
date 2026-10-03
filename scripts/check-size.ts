// Complexity and size limits, fast enough to run after every edit and before every commit
// (wired up in .claude/settings.json and .githooks/pre-commit).
//
//   node scripts/check-size.ts [files…]   working-tree files (default: everything changed vs HEAD)
//   node scripts/check-size.ts --staged   what's staged, as staged (the pre-commit hook)
//   node scripts/check-size.ts --all      every source file, no ratchet (a report, not a gate)
//
// Limits: oxlint for function-level rules (.oxlintrc.size.json: complexity, lines per function,
// depth, params), and a line counter here for whole-file size (code lines only: blank and comment
// lines don't count; .svelte counts markup too; Objective-C gets the file limit only).
//
// It's a ratchet: only violations that are new or worse than in HEAD fail, so touching an old,
// oversized file never blocks an unrelated fix, but nothing gets bigger or more tangled.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const OXLINT = join(ROOT, "node_modules/.bin/oxlint");
const CONFIG = join(ROOT, ".oxlintrc.size.json");
const FILE_LIMIT = 300;
const TEST_FILE_LIMIT = 400;
const LINTED = new Set([".ts", ".mts", ".cts", ".svelte", ".js", ".mjs", ".cjs"]);
const COUNTED = new Set([...LINTED, ".m"]);
const SKIP = [/(^|\/)node_modules\//, /(^|\/)(dist|out|build)\//, /\.d\.ts$/, /\/components\/ui\//, /\.timestamp-\d+/];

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

function wanted(path: string): boolean {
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

const isTest = (path: string) => /\.test\.[mc]?ts$/.test(path);

function fileProblems(path: string, text: string): Problem[] {
  const limit = isTest(path) ? TEST_FILE_LIMIT : FILE_LIMIT;
  const value = codeLines(text, extname(path));
  if (value <= limit) return [];
  return [{ file: path, line: 1, rule: "file-size", subject: "file", value, limit, message: `${value} code lines (max ${limit})` }];
}

interface OxDiagnostic {
  message: string;
  code: string;
  filename: string;
  labels?: { span: { line: number } }[];
}

/** Function-level problems for files under `dir` (paths relative to it). */
function lintProblems(dir: string, paths: string[]): Problem[] {
  const files = paths.filter((p) => LINTED.has(extname(p)));
  if (!files.length) return [];
  let out: string;
  try {
    out = execFileSync(OXLINT, ["-c", CONFIG, "-f", "json", ...files], { cwd: dir, encoding: "utf8", maxBuffer: 64 << 20 });
  } catch (e) {
    out = (e as { stdout?: string }).stdout ?? ""; // non-zero exit when it finds something
  }
  const { diagnostics } = JSON.parse(out) as { diagnostics: OxDiagnostic[] };
  return diagnostics.map((d) => {
    const nums = [...d.message.matchAll(/\d+/g)].map((m) => Number(m[0]));
    const name = /[`']([^`']+)[`']/.exec(d.message)?.[1] ?? "(anonymous)";
    const rule = d.code.replace(/^eslint\(|\)$/g, "");
    return {
      file: relative(dir, resolve(dir, d.filename)),
      line: d.labels?.[0]?.span.line ?? 1,
      rule,
      subject: name,
      value: nums[0] ?? 0,
      limit: nums[1] ?? 0,
      message: d.message,
    };
  });
}

/** All problems in a set of files, given a way to read each one. Lints from a scratch copy so
 *  HEAD and staged versions can be checked exactly as they are. */
function problemsIn(paths: string[], read: (p: string) => string | null): Problem[] {
  const dir = mkdtempSync(join(tmpdir(), "check-size-"));
  try {
    const present: string[] = [];
    const problems: Problem[] = [];
    for (const p of paths) {
      const text = read(p);
      if (text === null) continue;
      mkdirSync(dirname(join(dir, p)), { recursive: true });
      writeFileSync(join(dir, p), text);
      present.push(p);
      problems.push(...fileProblems(p, text));
    }
    return [...problems, ...lintProblems(dir, present)];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A file as of HEAD. A .ts that replaced a .js/.mjs/.cjs counts as the same file, so converting
 *  to TypeScript doesn't turn old problems into new ones. */
const fromHead = (p: string): string | null => {
  const candidates = [p, ...(p.endsWith(".ts") ? [".js", ".mjs", ".cjs"].map((ext) => p.replace(/\.ts$/, ext)) : [])];
  for (const c of candidates) {
    try {
      return git("show", `HEAD:${c}`);
    } catch {
      /* not there under this name */
    }
  }
  return null; // new file
};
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
  for (const p of before) worst.set(key(p), [...(worst.get(key(p)) ?? []), p.value].sort((a, b) => b - a));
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

/** Problems to report: everything (--all), or what's new or worse than HEAD. */
function check(mode: Mode, args: string[]): Problem[] {
  const paths = pathsFor(mode, args);
  if (!paths.length) return [];
  const now = problemsIn(paths, mode === "staged" ? fromIndex : fromDisk);
  const found = mode === "all" ? now : ratchet(problemsIn(paths, fromHead), now);
  return found.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

function report(found: Problem[], mode: Mode): void {
  const lead = mode === "all" ? `${found.length} over the limits:` : `${found.length} new or worse than HEAD (split it up rather than raise the limit):`;
  console.error([lead, ...found.map((p) => `  ${p.file}:${p.line}  ${p.rule}  ${p.message}`)].join("\n"));
}

/** As a Claude Code hook: the event arrives as JSON on stdin; exit 2 hands stderr to the agent.
 *  "edit" (PostToolUse on Write/Edit) checks the file just written; "stop" checks everything
 *  changed, once per stop (a second stop in a row goes through, so it can never loop). */
function hook(kind: string): number {
  const input = JSON.parse(readFileSync(0, "utf8") || "{}") as { tool_input?: { file_path?: string }; stop_hook_active?: boolean };
  if (kind === "stop" && input.stop_hook_active) return 0;
  const file = input.tool_input?.file_path;
  const found = kind === "edit" ? (file ? check("files", [file]) : []) : check("files", []);
  if (!found.length) return 0;
  report(found, "files");
  return 2;
}

function main(argv: string[]): number {
  const hookArg = argv.find((a) => a.startsWith("--hook="));
  if (hookArg) return hook(hookArg.slice("--hook=".length));
  const mode: Mode = argv.includes("--all") ? "all" : argv.includes("--staged") ? "staged" : "files";
  const found = check(
    mode,
    argv.filter((a) => !a.startsWith("--")),
  );
  if (!found.length) return 0;
  report(found, mode);
  return 1;
}

if (process.argv[1] === import.meta.filename) process.exitCode = main(process.argv.slice(2));
