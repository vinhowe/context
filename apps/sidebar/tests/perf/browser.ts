// The built renderer in headless Chrome, with the behavior test's stand-in for main and a
// generated log: open it, and time keys from keydown to the frame after they're done.
import { readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { chromium, type Page } from "playwright-core";
import type { Ev } from "../../src/shared/events.ts";
import { STUB } from "../behavior/stub.ts";
import { installPerf, installSpeck, shiftClock, watchChanges, watchStartup, withLog, type Until } from "./page.ts";
import { stat, type Stat } from "./stats.ts";

const CHROME = process.env.CHROME ?? "/usr/bin/google-chrome-stable";
const ZONE = "America/Denver";
const TYPES: Partial<Record<string, string>> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".json": "application/json",
  ".wasm": "application/wasm",
};

export interface Session {
  page: Page;
  close: () => Promise<void>;
}

/** The renderer at `root` (apps/sidebar/out/renderer), on a page whose log is `evs` and whose
 *  clock starts at `now` (and runs). */
export async function openPage(root: string, evs: Ev[], now: number): Promise<Session> {
  // Frames come as soon as there's something to draw, so a key's time is its work, not the wait
  // for the next vsync.
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ["--disable-gpu-vsync", "--disable-frame-rate-limit"],
  });
  const context = await browser.newContext({
    viewport: { width: 340, height: 820 },
    timezoneId: ZONE,
    bypassCSP: true,
  });
  const page = await context.newPage();
  await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "platform", { get: () => "MacIntel" }));
  await page.addInitScript(shiftClock, now - Date.now());
  await page.addInitScript(installSpeck);
  await page.addInitScript(watchChanges);
  await page.addInitScript(installPerf);
  await page.addInitScript(watchStartup);
  // (The stub, its seed log aside: the generated one is the hub's, filled before the hub starts.)
  const [hooks, , ...rest] = STUB;
  for (const install of [hooks, withLog, ...rest]) if (install) await page.addInitScript(install);
  const log = JSON.stringify(evs);
  await page.route("http://sidebar.test/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/perf-log.json") return route.fulfill({ body: log, contentType: "application/json" });
    const file = path === "/" ? "index.html" : path;
    return route.fulfill({ body: readFileSync(join(root, file)), contentType: TYPES[extname(file)] ?? "" });
  });
  page.on("pageerror", (e) => {
    console.error(`page error: ${String(e)}`);
  });
  return { page, close: () => browser.close() };
}

/** Load (or reload) the page; how long until the log was handed over and Today's first row painted. */
export async function start(page: Page): Promise<{ loaded: number; painted: number }> {
  await page.goto("http://sidebar.test/");
  // (A cold start reads the whole log into the store's tables: the heavy log takes most of a minute.)
  await page.waitForFunction(() => window.__perf.startup.painted !== undefined, null, { timeout: 120_000 });
  const s = await page.evaluate(() => window.__perf.startup);
  await page.waitForTimeout(300);
  return { loaded: s.loaded ?? NaN, painted: s.painted ?? NaN };
}

/** Press a key and time it until `until`. */
export async function timed(page: Page, key: string, until: Until = { kind: "frame" }): Promise<number> {
  await page.evaluate((u) => {
    window.__perf.arm(u);
  }, until);
  await page.keyboard.press(key);
  const ms = await page.evaluate(() => window.__perf.result());
  if (Number.isNaN(ms)) console.error(`  ${key}: never finished (${JSON.stringify(until)})`);
  return ms;
}

/** `n` keys sent back to back, as when one is held: time per key, first keydown to the frame
 *  after the last. */
export async function held(page: Page, key: string, n: number): Promise<number> {
  await page.evaluate((count) => {
    window.__perf.arm({ kind: "keys", n: count });
  }, n);
  for (let i = 0; i < n; i++) await page.keyboard.press(key);
  return (await page.evaluate(() => window.__perf.result())) / n;
}

/** Run code in the page (selecting a row, setting up), then let it settle. */
export async function run(page: Page, js: string): Promise<void> {
  await page.evaluate(js);
  await page.waitForTimeout(50);
}

export async function keys(page: Page, ...ks: string[]): Promise<void> {
  for (const k of ks) await page.keyboard.press(k);
  await page.waitForTimeout(50);
}

/** `n` samples of something timed. */
export async function sample(name: string, n: number, one: (i: number) => Promise<number>): Promise<Stat> {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(await one(i));
  return stat(name, out);
}
