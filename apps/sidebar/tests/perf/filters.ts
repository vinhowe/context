// The / filter, timed in the page: applying one that looks inside (at Today, every filing; in the
// biggest thread, it and its sub-threads), ' on and off, moving in what it finds, and a new fact
// while it's on. Each place's filter is cleared again before the next scene.
import type { Page } from "playwright-core";
import type { Ev } from "../../src/shared/model.ts";
import { keys, sample, timed } from "./browser.ts";
import { moving, remote } from "./scenes.ts";
import { stat, type Stat } from "./stats.ts";

const N = 8;

/** Words thousands of entries have, each short of a letter, so each is matched fuzzily against
 *  every entry (and a different one each time: nothing found before is kept for it). */
const LINES = ["pln", "frmng", "chptr", "evning"];

/** The / line on a few words, ↵ timed; each time then the line emptied, ↵ (clearing it) timed. */
async function applying(page: Page, at: string): Promise<Stat[]> {
  const on: number[] = [];
  const off: number[] = [];
  for (const line of LINES) {
    await keys(page, "/");
    await page.keyboard.type(line);
    on.push(await timed(page, "Enter"));
    await keys(page, "/", "Control+a", "Backspace");
    off.push(await timed(page, "Enter"));
  }
  return [stat(`${at}: / and a word, ↵`, on), stat(`${at}: ↵ on an empty / line (none)`, off)];
}

/** ' on and off, then with it on: moving through what it finds, and new facts arriving. */
async function relevant(page: Page, at: string, base: Ev): Promise<Stat[]> {
  const toggled = await sample(`${at}: ' (on, and off)`, N, () => timed(page, "'"));
  await keys(page, "'");
  const out = [...(await moving(page, `${at}, ' on`)), ...(await remote(page, base, `${at}, ' on`))];
  await keys(page, "'");
  return [toggled, ...out];
}

/** At Today, where / looks through every filing. */
export async function filterAtToday(page: Page, base: Ev): Promise<Stat[]> {
  return [...(await applying(page, "filter: at Today")), ...(await relevant(page, "filter: at Today", base))];
}

/** In the thread on screen (the biggest one), and inside it. */
export async function filterInThread(page: Page, base: Ev): Promise<Stat[]> {
  return [...(await applying(page, "filter: in the thread")), ...(await relevant(page, "filter: in the thread", base))];
}
