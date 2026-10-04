// Long logs render only the rows in view (inview.svelte.ts); the behavior test's logs are short,
// so it never sees that. This drives a long generated log through moving, jumping, folding,
// going in and out and new entries, in this tree's renderer and in another commit's (by default
// HEAD, from before any of this), and says where what's on screen differs: the selected row,
// whether it's in full view, and the rows in view.
//
//   node --import ./tests/perf/resolve.ts tests/perf/check.ts [ref]     (SIZE=heavy: the heavy log)
process.env.TZ = "America/Denver";

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Page } from "playwright-core";
import { openPage, start } from "./browser.ts";
import { generate, SHAPES } from "./generate.ts";

const APP = resolve(import.meta.dirname, "../..");
const REPO = resolve(APP, "../..");
const NOW = Date.parse("2026-10-03T21:00:00.000Z");
const SIZE = process.env.SIZE === "heavy" ? "heavy" : "realistic";

const STEPS: string[][] = [
  ["j"],
  ["j"],
  ["k"],
  ["G"],
  ["k"],
  ["k"],
  ["g", "g"],
  ["Control+d"],
  ["Control+d"],
  ["Control+u"],
  ["l"],
  ["j"],
  ["j"],
  ["h"],
  ["h"],
  ["G"],
  ["Enter"],
  ["k"],
  ["k"],
  ["g", "g"],
  ["j"],
  ["Control+d"],
  ["G"],
  ["l"],
  ["o"],
  ["Escape"],
  ["q"],
  ["]"],
  ["["],
  ["'"],
  ["j"],
  ["'"],
  ["Space"],
  ["Escape"],
  ["G"],
  ["g", "g"],
  // Into the biggest thread near the top, and a long way up and back down it.
  ["g", "g"],
  ["j", "j", "j", "j", "j", "j"],
  ["Enter"],
  Array<string>(40).fill("k"),
  Array<string>(25).fill("k"),
  ["Control+u", "Control+u", "Control+u"],
  ["Control+u"],
  Array<string>(30).fill("j"),
  ["Control+d"],
  ["G"],
  ["k"],
  ["g", "g"],
  ["j"],
  ["j"],
  ["l"],
  ["l"],
  ["h"],
  ["G"],
  ["-"],
  ["G"],
  ["k", "k", "k"],
];

function build(app: string): string {
  execFileSync("pnpm", ["exec", "electron-vite", "build"], { cwd: app, stdio: "ignore" });
  return join(app, "out/renderer");
}

function checkout(ref: string): { app: string; remove: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "inview-"));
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

/** What's on screen (in the browser). */
function seen() {
  const box = document.querySelector("main")?.getBoundingClientRect() ?? new DOMRect();
  const rows = [...document.querySelectorAll("main [data-row]")];
  const key = (r: Element | undefined) => r?.getAttribute("data-row") ?? null;
  const overlaps = (b: DOMRect) => b.bottom > box.top + 2 && b.top < box.bottom - 2;
  const sel = rows.find((r) => r.querySelector(":scope > [data-entry] > div.absolute"));
  const s = sel?.getBoundingClientRect() ?? new DOMRect(0, -1e6);
  return {
    header: document.querySelector("header h1")?.textContent,
    selected: key(sel),
    whole: s.top >= box.top - 1 && s.bottom <= box.bottom + 1,
    inView: rows
      .filter((r) => overlaps(r.getBoundingClientRect()))
      .map((r) => [key(r), r.getBoundingClientRect().top, r.getBoundingClientRect().height] as const),
  };
}

async function walk(page: Page): Promise<ReturnType<typeof seen>[]> {
  const out = [];
  for (const keys of STEPS) {
    for (const k of keys) await page.keyboard.press(k);
    await page.waitForTimeout(250);
    out.push(await page.evaluate(seen));
  }
  return out;
}

async function run(root: string): Promise<ReturnType<typeof seen>[]> {
  const { page, close } = await openPage(root, generate(SHAPES[SIZE], NOW), NOW);
  await start(page);
  try {
    return await walk(page);
  } finally {
    await close();
  }
}

type Seen = ReturnType<typeof seen>;

/** The same on screen: the same rows, within a pixel (a long log's spaces can be a fraction of a
 *  pixel off). */
function same(a: Seen | undefined, b: Seen | undefined): boolean {
  if (!a || !b || a.header !== b.header || a.selected !== b.selected || a.whole !== b.whole) return false;
  const near = (x: number, y: number) => Math.abs(x - y) <= 1.5;
  return (
    a.inView.length === b.inView.length &&
    a.inView.every(([k, top, h], i) => {
      const [k2 = null, top2 = NaN, h2 = NaN] = b.inView[i] ?? [];
      return k === k2 && near(top, top2) && near(h, h2);
    })
  );
}

const other = checkout(process.argv[2] ?? "HEAD");
try {
  const [was, now] = await Promise.all([run(build(other.app)), run(build(APP))]);
  let differ = 0;
  STEPS.forEach((keys, i) => {
    if (same(was[i], now[i])) return;
    differ++;
    console.log(`#${String(i)} ${keys.join(" ")}\n  was: ${JSON.stringify(was[i])}\n  now: ${JSON.stringify(now[i])}`);
  });
  console.log(`${String(STEPS.length)} steps, ${String(differ)} differ`);
} finally {
  other.remove();
}
