// Today's threads, timed in the page: moving through Recent (each row with its areas' dots),
// opening an area's fold (the threads inside it, mirrors marked) and folding it, and Today painted
// with every fold open (zR) and closed again (zM).
import type { Page } from "playwright-core";
import { keys, sample, timed } from "./browser.ts";
import type { Stat } from "./stats.ts";

const N = 12;

/** Select the first row under a section's heading, with j from the top (as a person would: a
 *  long Today renders only the rows near view, so it may not be there to click yet). */
async function firstUnder(page: Page, heading: string): Promise<void> {
  await keys(page, "g", "g");
  for (let i = 0; i < 200; i++) {
    const there = await page.evaluate((h) => {
      const head = [...document.querySelectorAll("main div")].find((d) => d.textContent.trim() === h);
      let n = head?.nextElementSibling;
      while (n && !n.matches("[data-row]")) n = n.nextElementSibling;
      return !!n?.querySelector(":scope > [data-entry] > div.absolute");
    }, heading);
    if (there) return;
    await page.keyboard.press("j");
  }
  throw new Error(`no rows under ${heading}`);
}

export async function byArea(page: Page): Promise<Stat[]> {
  await firstUnder(page, "Recent");
  const recent = await sample("Today: j / k in Recent", N, (i) => timed(page, i % 2 ? "k" : "j"));
  await firstUnder(page, "By area");
  const fold = await sample("Today: l / h on an area (its threads)", N, (i) => timed(page, i % 2 ? "h" : "l"));
  const all = await sample("Today: zR / zM (every fold open, then closed)", 6, async (i) => {
    await page.keyboard.press("z");
    return timed(page, i % 2 ? "M" : "R");
  });
  await keys(page, "z", "M", "g", "g");
  return [recent, fold, all];
}
