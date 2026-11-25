// The threads view (gt), timed in the page: moving through Recent (each row with its areas' dots),
// opening an area's fold (the threads inside it, mirrors marked) and folding it, and the view
// painted with every fold open (zR) and closed again (zM). Then q, back to Today.
import type { Page } from "playwright-core";
import { keys, sample, timed } from "./browser.ts";
import { stat, type Stat } from "./stats.ts";

const N = 12;

/** Select the first row under a section: its chip in the summary line (to its heading, as a
 *  click does), then j. */
async function firstUnder(page: Page, heading: string): Promise<void> {
  const there = await page.evaluate((h) => {
    const chip = [...document.querySelectorAll("header button")].find((b) => b.firstChild?.textContent === h);
    if (chip instanceof HTMLElement) chip.click();
    return !!chip;
  }, heading);
  if (!there) throw new Error(`no section ${heading}`);
  await keys(page, "j");
}

export async function byArea(page: Page): Promise<Stat[]> {
  await page.keyboard.press("g");
  const open = await timed(page, "t");
  await firstUnder(page, "Recent");
  const recent = await sample("threads: j / k in Recent", N, (i) => timed(page, i % 2 ? "k" : "j"));
  await firstUnder(page, "By area");
  const fold = await sample("threads: l / h on an area (its threads)", N, (i) => timed(page, i % 2 ? "h" : "l"));
  const all = await sample("threads: zR / zM (every fold open, then closed)", 6, async (i) => {
    await page.keyboard.press("z");
    return timed(page, i % 2 ? "M" : "R");
  });
  await keys(page, "z", "M", "q");
  return [stat("Today: gt (the threads view)", [open]), recent, fold, all];
}
