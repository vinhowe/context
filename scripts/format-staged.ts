// Before each commit: Prettier on the staged files (from .githooks/pre-commit). A file staged
// whole is formatted and staged again; a file staged only in part is only checked, so formatting
// never sweeps unstaged changes into the commit. Formatting happens here, once per commit,
// rather than after every edit: fast where it matters, and nobody's buffer changes under them.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as prettier from "prettier";

const ROOT = join(import.meta.dirname, "..");
const IGNORE = [".prettierignore", ".gitignore"].map((f) => join(ROOT, f));
const git = (...args: string[]) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8" });
const lines = (s: string) => s.split("\n").filter(Boolean);

/** Prettier's version of a file, or null when Prettier doesn't handle it. */
async function formatted(path: string, text: string): Promise<string | null> {
  const file = join(ROOT, path);
  const info = await prettier.getFileInfo(file, { ignorePath: IGNORE });
  if (info.ignored || !info.inferredParser) return null;
  const options = await prettier.resolveConfig(file);
  return prettier.format(text, { ...options, filepath: file });
}

/** What's staged, less submodules: a submodule is staged as a commit, not a file to format. */
function stagedFiles(): string[] {
  const SUBMODULE = "160000";
  return lines(git("diff", "--cached", "--raw", "--diff-filter=ACMR")).flatMap((line) => {
    const [meta = "", ...paths] = line.split("\t");
    const path = paths.at(-1);
    return path === undefined || meta.split(" ")[1] === SUBMODULE ? [] : [path];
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
    `Not formatted, and only partly staged (so left alone): ${unformatted.join(", ")}\nRun \`pnpm format\`, or stage the whole file.`,
  );
  return 1;
}

process.exitCode = await main();
