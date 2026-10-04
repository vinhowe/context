// The renderer's behavior test: 334 steps through every key, picker and command, compared with
// what they showed last time it was right. Slow (about a minute), so it's run on purpose, never
// from a hook:
//
//   pnpm test:behavior                 build this tree's renderer; compare with golden.json
//   pnpm test:behavior --update        after an intended change: record it (commit it with the change)
//   pnpm test:behavior --against <ref> side by side with another commit, live (adds screenshots)
//
// Needs Chrome (CHROME, default /usr/bin/google-chrome-stable).
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { FEATURES } from "../../src/shared/features.ts";
import { drive, type Snapshot, type Trace } from "./drive.ts";

const HERE = import.meta.dirname;
const APP = resolve(HERE, "../..");
const REPO = resolve(APP, "../..");
const GOLDEN = join(HERE, "golden.json");
const FIELDS = ["scroll", "text", "focus", "input", "selected", "calls", "dom", "shot"] as const;

function build(app: string): string {
  execFileSync("pnpm", ["exec", "electron-vite", "build"], { cwd: app, stdio: "ignore" });
  return join(app, "out/renderer");
}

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

/** Where two values first differ, with a little context. */
function where(a: string, b: string): string {
  let p = 0;
  while (p < a.length && a[p] === b[p]) p++;
  const from = Math.max(0, p - 60);
  return `  was: …${a.slice(from, p + 160)}\n  now: …${b.slice(from, p + 160)}`;
}

function compare(was: Snapshot[], now: Snapshot[]): string[] {
  const out: string[] = [];
  for (const [i, a] of was.entries()) {
    const b = now[i];
    if (!b) return [...out, `#${String(i)} ${a.label}: missing (the script is shorter now)`];
    for (const k of FIELDS) {
      const va = JSON.stringify(a[k]);
      const vb = b[k] === undefined ? "(none)" : JSON.stringify(b[k]); // a field can go: the input closed
      if (va === vb || a[k] === undefined) continue;
      out.push(`#${String(i)} ${a.label} [${k}]` + (k === "dom" || k === "shot" ? "" : `\n${where(va, vb)}`));
    }
  }
  const fresh = now.slice(was.length).map((s, i) => `#${String(was.length + i)} ${s.label}: new (not recorded yet)`);
  return [...out, ...fresh];
}

const realErrors = (t: Trace) => t.errors.filter((e) => !e.includes("ERR_UNKNOWN_URL_SCHEME")); // asset:// images

function report(diffs: string[], errors: string[], steps: number): number {
  for (const d of diffs) console.log(d);
  for (const e of errors) console.log(`page error: ${e}`);
  console.log(`${String(steps)} steps, ${String(diffs.length)} differences, ${String(errors.length)} page errors`);
  return diffs.length || errors.length ? 1 : 0;
}

/** Features the run never uses: worth a step, or only main counts them (shortcuts, the away rule). */
function unused(t: Trace): void {
  const left = FEATURES.filter((f) => !t.used.includes(f));
  console.log(`${String(left.length)} of ${String(FEATURES.length)} features the run never uses: ${left.join(", ")}`);
}

async function against(ref: string, height: number): Promise<number> {
  const other = checkout(ref);
  try {
    const [was, now] = await Promise.all([
      drive({ root: build(other.app), height, shots: true }),
      drive({ root: build(APP), height, shots: true }),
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
  if (ref) return against(ref, height);
  const now = await drive({ root: build(APP), height });
  unused(now);
  if (argv.includes("--update")) {
    writeFileSync(GOLDEN, JSON.stringify(now.steps, null, 1) + "\n");
    console.log(`recorded ${String(now.steps.length)} steps in golden.json`);
    return report([], realErrors(now), now.steps.length);
  }
  const was = JSON.parse(readFileSync(GOLDEN, "utf8")) as Snapshot[];
  return report(compare(was, now.steps), realErrors(now), now.steps.length);
}

process.exitCode = await main(process.argv.slice(2));
