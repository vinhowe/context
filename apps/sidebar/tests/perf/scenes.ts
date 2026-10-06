// The interactions measured, in the order a person might use them: at Today, then in the biggest
// thread, then events from another device. Each is a key (or keys) timed from keydown to the
// frame after it's done; actions that write wait for their events to come back from "main".
import type { Page } from "playwright-core";
import { titleOf, type Ev, type Id, type Model } from "../../src/shared/model.ts";
import { dayOf, planFor } from "../../src/shared/plan.ts";
import { byArea } from "./areas.ts";
import { held, keys, run, sample, timed } from "./browser.ts";
import { stat, type Stat } from "./stats.ts";

const EVENTS = { kind: "events" } as const;
const N = 12;

/** Select a top-level row near the top of Today by its entry, as a click does (from the top,
 *  where it's rendered however long the log is). */
async function select(page: Page, id: Id): Promise<void> {
  await keys(page, "g", "g");
  await run(page, `document.querySelector('main [data-row="/${id}"] [data-entry]').click()`);
}

export interface Targets {
  /** On today's plan. */
  planned: Id;
  /** The biggest thread with a row near the top of Today (in the day's sections). */
  thread: Id;
  title: string;
}

/** What to act on: from the model, the first of the biggest threads that has a row at the top of
 *  Today. */
export async function targets(page: Page, m: Model, now: number): Promise<Targets> {
  const planned = planFor(m, dayOf(now))[0]?.entry;
  const bySize = m
    .threads()
    .filter((t) => t.state !== "resolved")
    .sort((a, b) => b.members.size - a.members.size)
    .map((t) => t.id);
  const thread = await page.evaluate((ids) => {
    const top = [...document.querySelectorAll("main [data-row]")].slice(0, 30).map((r) => r.getAttribute("data-row"));
    return ids.find((id) => top.includes(`/${id}`));
  }, bySize);
  if (!planned || !thread) throw new Error("nothing planned today, or no thread at Today");
  return { planned, thread, title: titleOf(m.get(thread)) };
}

export async function moving(page: Page, at: string): Promise<Stat[]> {
  return [
    await sample(`${at}: j / k`, N * 2, (i) => timed(page, i < N ? "j" : "k")),
    await sample(`${at}: hold j (per key)`, 3, (i) => held(page, i % 2 ? "k" : "j", 30)),
    await sample(`${at}: G / gg`, N, async (i) => {
      if (i % 2) return timed(page, "G");
      await page.keyboard.press("g");
      return timed(page, "g");
    }),
    await sample(`${at}: ⌃d / ⌃u`, N, (i) => timed(page, i % 2 ? "Control+u" : "Control+d")),
  ];
}

async function overlays(page: Page): Promise<Stat[]> {
  return [
    await sample("Today: ] / [", N, (i) => timed(page, i % 2 ? "[" : "]")),
    await sample("Today: g' (pins view, and back)", N, async () => {
      await page.keyboard.press("g");
      return timed(page, "'");
    }),
    await sample("Today: ? (help, and back)", N, () => timed(page, "?")),
    await sample("Today: gp", N, async () => {
      await page.keyboard.press("g");
      return timed(page, "p");
    }),
    await sample("Today: Space (finder)", 6, async () => {
      const ms = await timed(page, "Space", { kind: "sel", sel: "input" });
      await keys(page, "Escape");
      return ms;
    }),
    await finder(page),
  ];
}

async function finder(page: Page): Promise<Stat> {
  await keys(page, "Space");
  const s = await sample("finder: typing", 8, (i) => timed(page, "blog outline"[i] ?? "x"));
  await keys(page, "Escape");
  return s;
}

async function planning(page: Page, t: Targets): Promise<Stat[]> {
  await select(page, t.planned);
  const out = [
    await sample("Today: l / h (fold)", N, (i) => timed(page, i % 2 ? "h" : "l")),
    await sample("Today: x (done, and not)", 6, () => timed(page, "x", EVENTS)),
    await sample("Today: c (opens the line)", 6, async () => {
      const ms = await timed(page, "c");
      await keys(page, "Escape", "Escape");
      return ms;
    }),
    await sample("Today: P (opens the line)", 6, async () => {
      const ms = await timed(page, "P");
      await keys(page, "Escape", "Escape");
      return ms;
    }),
  ];
  const dd = await sample("Today: dd / u", 8, async (i) => {
    if (i % 2) return timed(page, "u", EVENTS);
    await select(page, t.planned);
    await page.keyboard.press("d");
    return timed(page, "d", EVENTS);
  });
  return [...out, dd];
}

/** Into the thread and back: ↵ (a focus, so the view follows it back from main) and q. */
async function entering(page: Page, t: Targets): Promise<Stat[]> {
  const into: number[] = [];
  const back: number[] = [];
  for (let i = 0; i < 4; i++) {
    await select(page, t.thread);
    into.push(await timed(page, "Enter", { kind: "title", text: t.title }));
    back.push(await timed(page, "q", EVENTS));
  }
  return [stat("Today: ↵ into the biggest thread", into), stat("thread: q (back to Today)", back)];
}

/** # in the entry box at Today: the picker over every thread (then taken back). */
async function mentioning(page: Page): Promise<Stat[]> {
  await keys(page, "o");
  const open = await sample("composer: # at Today (the thread picker)", 6, async () => {
    const ms = await timed(page, "#");
    await keys(page, "Backspace");
    return ms;
  });
  await keys(page, "Escape", "Escape");
  return [open];
}

export async function atToday(page: Page, t: Targets): Promise<Stat[]> {
  return [
    ...(await mentioning(page)),
    ...(await moving(page, "Today")),
    ...(await byArea(page)),
    ...(await overlays(page)),
    ...(await planning(page, t)),
    ...(await entering(page, t)),
  ];
}

async function writing(page: Page): Promise<Stat[]> {
  await keys(page, "o");
  const typing = await sample("composer: typing", 10, () => timed(page, "a"));
  const send = await sample("composer: ⌘↵ until it shows", 6, async (i) => {
    await page.keyboard.type(` perf note ${String(i)}`);
    return timed(page, "Meta+Enter", EVENTS);
  });
  await keys(page, "Escape", "Escape");
  return [typing, send];
}

async function filtering(page: Page): Promise<Stat[]> {
  const open = await sample("thread: / (filter line)", 6, async () => {
    const ms = await timed(page, "/");
    await keys(page, "Escape", "Escape");
    return ms;
  });
  await keys(page, "/");
  const typing = await sample("filter: typing", 6, (i) => timed(page, "words"[i] ?? "s"));
  const apply = await timed(page, "Enter");
  await keys(page, "/", "Control+a", "Backspace");
  const clear = await timed(page, "Enter");
  return [open, typing, await sample("filter: ↵ (apply, then clear)", 2, (i) => Promise.resolve(i ? clear : apply))];
}

export async function inThread(page: Page, t: Targets): Promise<Stat[]> {
  await select(page, t.thread);
  await timed(page, "Enter", { kind: "title", text: t.title });
  return [...(await moving(page, "thread")), ...(await filtering(page)), ...(await writing(page))];
}

/** Events from another device: a new entry (applied), and one an hour late (replayed). Stamped
 *  by the page's clock. */
export async function remote(page: Page, base: Ev, where: string): Promise<Stat[]> {
  const push = (i: number, back: number) =>
    page.evaluate(({ ev, back }) => window.__perf.remote([{ ...ev, at: new Date(Date.now() - back).toISOString() }]), {
      back,
      ev: {
        ...base,
        id: `ZZ${where}${String(back)}${String(i).padStart(4, "0")}`,
        device: "phone",
        type: "create",
        data: { entry: `R${where}${String(back)}${String(i)}`, text: `from the phone ${String(i)}` },
      },
    });
  return [
    await sample(`${where}: remote event, applied`, N, (i) => push(i, 0)),
    await sample(`${where}: remote event, late (replays)`, 6, (i) => push(i, 3_600_000)),
  ];
}
