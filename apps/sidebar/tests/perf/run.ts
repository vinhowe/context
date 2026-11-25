// How fast the sidebar is with a long history: generated logs at two sizes (generate.ts), the
// shared code's queries timed in Node (queries.ts), and keys timed in the built renderer in
// headless Chrome (scenes.ts), each against a budget. Run on purpose (a few minutes), never a hook:
//
//   pnpm test:perf                       build, then measure both sizes
//   pnpm test:perf --no-build            measure the renderer already built
//   pnpm test:perf --size heavy          one size only
//   pnpm test:perf --queries             only the queries, in Node (seconds)
//   pnpm test:perf --out now.json        also save the numbers
//   pnpm test:perf --before was.json     show saved numbers beside these
//   pnpm test:perf --no-spin             without a core kept busy (see main)
//
// Needs Chrome (CHROME, default /usr/bin/google-chrome-stable).
process.env.TZ = "America/Denver"; // days are local dates: the same zone as the page

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Worker } from "node:worker_threads";
import { modelOf } from "../../src/shared/livestore/local.ts";
import { openPage, start } from "./browser.ts";
import { generate, SHAPES } from "./generate.ts";
import { queries } from "./queries.ts";
import { filterAtToday, filterInThread } from "./filters.ts";
import { atToday, inThread, remote, targets } from "./scenes.ts";
import { stat, table, type Stat } from "./stats.ts";

const APP = resolve(import.meta.dirname, "../..");
/** When the generated logs end, and the page's clock starts: a Saturday afternoon, with the day
 *  planned and under way. */
const NOW = Date.parse("2027-11-20T21:00:00.000Z");
type Size = keyof typeof SHAPES;

/** In the page: a key, one 60 Hz frame; typing, half of one; startup, a few hundred ms; an event
 *  arriving late (rare: a device that was offline), a full replay, so a few frames. */
function budgetOf(name: string): number | undefined {
  if (name.startsWith("startup")) return 400;
  if (name.includes("late (replays)")) return 50;
  if (name.includes("typing")) return 8;
  if (/^(Today|threads?|finder|filter|composer):/.test(name)) return 16;
  return undefined;
}

async function browser(size: Size, root: string): Promise<Stat[]> {
  const evs = generate(SHAPES[size], NOW);
  const t = { model: modelOf(evs) };
  const { page, close } = await openPage(root, evs, NOW);
  try {
    const starts = [];
    for (let i = 0; i < 5; i++) starts.push(await start(page));
    const at = await targets(page, t.model, NOW);
    const base = evs[0];
    if (!base) throw new Error("empty log");
    return [
      stat(
        "startup: log handed over",
        starts.map((s) => s.loaded),
      ),
      stat(
        "startup: Today painted",
        starts.map((s) => s.painted),
      ),
      ...(await remote(page, base, "Today")),
      ...(await atToday(page, at)),
      ...(await filterAtToday(page, base)),
      ...(await inThread(page, at)),
      ...(await filterInThread(page, base)),
      ...(await remote(page, base, "thread")),
    ];
  } finally {
    await close();
  }
}

type Results = Record<string, Record<string, Stat>>;

function collect(into: Results, size: Size, stats: Stat[]): void {
  for (const s of stats) (into[s.name] ??= {})[size] = s;
}

function print(results: Results, sizes: Size[], before?: Results): void {
  const rows = new Map<string, Map<string, Stat>>();
  const cols = before ? sizes.flatMap((s) => [`${s} was`, s]) : sizes;
  for (const [name, bySize] of Object.entries(results)) {
    const m = new Map<string, Stat>();
    for (const s of sizes) {
      const now = bySize[s];
      const was = before?.[name]?.[s];
      if (was) m.set(`${s} was`, was);
      if (now) m.set(s, now);
    }
    rows.set(name, m);
  }
  const budget = new Map([...rows.keys()].flatMap((n) => (budgetOf(n) ? [[n, budgetOf(n) ?? 0] as const] : [])));
  console.log(table(cols, rows, budget));
}

/** Measure every size: the queries, then (unless only those) the page. */
async function measure(sizes: Size[], queriesOnly: boolean): Promise<Results> {
  const results: Results = {};
  for (const size of sizes) {
    collect(results, size, queries(generate(SHAPES[size], NOW), NOW));
    if (!queriesOnly) collect(results, size, await browser(size, join(APP, "out/renderer")));
  }
  return results;
}

async function main(argv: string[]): Promise<void> {
  const arg = (name: string) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const only = arg("--size");
  const sizes: Size[] = only === "heavy" || only === "realistic" ? [only] : ["realistic", "heavy"];
  const queriesOnly = argv.includes("--queries");
  if (!argv.includes("--no-build") && !queriesOnly)
    execFileSync("pnpm", ["exec", "electron-vite", "build"], { cwd: APP, stdio: "ignore" });
  // One core kept busy throughout: with a power-saving CPU governor (as on neutron), a key after
  // a pause runs at a fraction of full speed, so the same key times anywhere from 15 to 40 ms.
  const spin = argv.includes("--no-spin") ? undefined : new Worker("for (;;) {}", { eval: true });
  const results = await measure(sizes, queriesOnly);
  await spin?.terminate();
  const was = arg("--before");
  print(results, sizes, was ? (JSON.parse(readFileSync(was, "utf8")) as Results) : undefined);
  const out = arg("--out");
  if (out) writeFileSync(out, JSON.stringify(results, null, 1) + "\n");
}

await main(process.argv.slice(2));
