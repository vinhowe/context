// The renderer's behavior test: about 600 steps through every key, picker and command, compared
// with what they showed last time it was right. Too slow for a hook (some seconds, and a few more
// to build the renderer when it has changed), so it's run on purpose:
//
//   pnpm test:behavior                 build this tree's renderer (build.ts); compare with golden.json
//   pnpm test:behavior --update        after an intended change: record it (commit it with the change)
//   pnpm test:behavior --against <ref> side by side with another commit, live (adds screenshots)
//
// Needs Chrome (CHROME, default /usr/bin/google-chrome-stable).
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { FEATURES } from "../../src/shared/features.ts";
import { built } from "./build.ts";
import { drive, type Snapshot, type Trace } from "./drive.ts";
import { compare, realErrors, record, report } from "./report.ts";

const HERE = import.meta.dirname;
const APP = resolve(HERE, "../..");
const REPO = resolve(APP, "../..");
const GOLDEN = join(HERE, "golden.json");

/** Another commit's sidebar, buildable: a detached worktree sharing this tree's node_modules. */
function checkout(ref: string): { app: string; remove: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "behavior-"));
  execFileSync("git", ["worktree", "add", "--detach", dir, ref], { cwd: REPO, stdio: "ignore" });
  symlinkSync(join(REPO, "node_modules"), join(dir, "node_modules"));
  symlinkSync(join(APP, "node_modules"), join(dir, "apps/sidebar/node_modules"));
  return {
    app: join(dir, "apps/sidebar"),
    remove: () => {
      execFileSync("git", ["worktree", "remove", "--force", dir], { cwd: REPO, stdio: "ignore" });
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Features the run never uses: worth a step, or only main counts them (shortcuts, the away rule). */
function unused(t: Trace): void {
  const left = FEATURES.filter((f) => !t.used.includes(f));
  console.log(`${String(left.length)} of ${String(FEATURES.length)} features the run never uses: ${left.join(", ")}`);
}

async function against(ref: string, height: number): Promise<number> {
  const other = checkout(ref);
  try {
    const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: other.app, encoding: "utf8" }).trim();
    console.log(`Comparing with ${ref} (${sha})`);
    const [was, now] = await Promise.all([
      drive({ root: built(other.app), height, shots: true }),
      drive({ root: built(APP), height, shots: true }),
    ]);
    return report(
      compare(was.steps, now.steps),
      [...realErrors(was).map((e) => `(${ref}) ${e}`), ...realErrors(now)],
      now.steps.length,
    );
  } finally {
    other.remove();
  }
}

async function main(argv: string[]): Promise<number> {
  const flag = (name: string) => argv.indexOf(name);
  const height = flag("--height") >= 0 ? Number(argv[flag("--height") + 1]) : 820;
  const ref = flag("--against") >= 0 ? argv[flag("--against") + 1] : undefined;
  if (existsSync(join(REPO, ".git"))) {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: REPO, encoding: "utf8" }).trim();
    console.log(
      `Testing ${git("rev-parse", "--short", "HEAD")}${git("status", "--porcelain") ? " with local changes" : ""}`,
    );
    if (!ref && !argv.includes("--update")) {
      const last = git("log", "-1", "--format=%h", "--", GOLDEN);
      const local = git("status", "--porcelain", "--", GOLDEN);
      console.log(`Comparing with golden.json (last commit ${last || "unknown"}${local ? ", modified locally" : ""})`);
    }
  }
  if (ref) return against(ref, height);
  const now = await drive({ root: built(APP), height });
  unused(now);
  if (argv.includes("--update")) return record(GOLDEN, now);
  const was = JSON.parse(readFileSync(GOLDEN, "utf8")) as Snapshot[];
  return report(compare(was, now.steps), realErrors(now), now.steps.length);
}

process.exitCode = await main(process.argv.slice(2));
