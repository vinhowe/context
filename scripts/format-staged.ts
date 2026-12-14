// Before each commit: Prettier and rustfmt on the staged files (from .githooks/pre-commit).
// A file staged whole is formatted and staged again; a file staged only in part is only checked,
// so formatting never sweeps unstaged changes into the commit. Formatting happens here, once per
// commit, rather than after every edit: fast where it matters, and nobody's buffer changes under them.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as prettier from "prettier";

const ROOT = join(import.meta.dirname, "..");
const IGNORE = [".prettierignore", ".gitignore"].map((f) => join(ROOT, f));
const RUSTFMT_CONFIG = join(ROOT, "rustfmt.toml");
const git = (...args: string[]) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8" });
const lines = (s: string) => s.split("\n").filter(Boolean);

let rustfmtMissing = false;

/** rustfmt's version of a Rust file, or null if rustfmt is unavailable. */
function formatRust(path: string, text: string): string | null {
  if (rustfmtMissing || path.startsWith("vendor/")) return null;
  const args = existsSync(RUSTFMT_CONFIG) ? ["--config-path", RUSTFMT_CONFIG] : ["--edition", "2024"];
  try {
    return execFileSync("rustfmt", args, {
      cwd: ROOT,
      input: text,
      encoding: "utf8",
      maxBuffer: 64 << 20,
      stdio: ["pipe", "pipe", "pipe"],
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      rustfmtMissing = true;
      return null;
    }
    throw err;
  }
}

/** Formatter's version of a file (rustfmt for .rs, Prettier otherwise), or null when unhandled. */
async function formatted(path: string, text: string): Promise<string | null> {
  if (path.endsWith(".rs")) return formatRust(path, text);
  const file = join(ROOT, path);
  const info = await prettier.getFileInfo(file, { ignorePath: IGNORE });
  if (info.ignored || !info.inferredParser) return null;
  const options = await prettier.resolveConfig(file);
  return prettier.format(text, { ...options, filepath: file });
}

/** What's staged, less submodules and symlinks: neither is a regular file to format. */
function stagedFiles(): string[] {
  const NON_FILE_MODES = new Set(["160000", "120000"]);
  return lines(git("diff", "--cached", "--raw", "--diff-filter=ACMR")).flatMap((line) => {
    const [meta = "", ...paths] = line.split("\t");
    const path = paths.at(-1);
    const mode = meta.split(" ")[1] ?? "";
    return path === undefined || NON_FILE_MODES.has(mode) ? [] : [path];
  });
}

async function main(): Promise<number> {
  const staged = stagedFiles();
  const partial = new Set(lines(git("diff", "--name-only")));
  const restaged: string[] = [];
  const unformatted: string[] = [];
  for (const path of staged) {
    const text = partial.has(path) ? git("show", `:${path}`) : readFileSync(join(ROOT, path), "utf8");
    const out = await formatted(path, text);
    if (out === null || out === text) continue;
    if (partial.has(path)) unformatted.push(path);
    else {
      writeFileSync(join(ROOT, path), out);
      restaged.push(path);
    }
  }
  if (restaged.length) git("add", "--", ...restaged);
  if (!unformatted.length) return 0;
  console.error(
    `Not formatted, and only partly staged (so left alone): ${unformatted.join(", ")}\nRun \`just fmt\` (or \`pnpm format\` / \`cargo fmt\`), or stage the whole file.`,
  );
  return 1;
}

process.exitCode = await main();
