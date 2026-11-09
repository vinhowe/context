// Drive one renderer build through the steps in headless Chrome and record what's visible after
// each: text, focus (and what's typed in a focused input), selection, calls into main, scroll, a
// normalized DOM (hashed), and optionally a screenshot hash. The clock is frozen, the time zone
// is pinned (days are local dates), the platform is a Mac (so Mod is ⌘), and window.sidebar is
// the stub, so runs are repeatable.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { STEPS, type Action } from "./script.ts";
import "./steps.ts";
import "./days.ts"; // more of the script, after steps.ts
import "./pins.ts"; // and the rest, after days.ts
import "./nav.ts"; // and after that, getting around
import "./filter.ts"; // then the / filter looking inside
import "./mention.ts"; // then the # picker and names
import "./areas.ts"; // then Today's threads: Recent and By area
import "./editing.ts"; // then editing in live preview, and :plain
import "./servers.ts"; // and which hub
import "./dayplan.ts"; // and the Plan in time
import "./planning.ts"; // then planning by name (C)
import "./canvas.ts"; // and what Canvas says is coming up
import "./done.ts"; // and what's done today, under Done
import "./order.ts"; // and a thread in your order
import "./buffers.ts"; // and last, the day's, week's and month's buffers
import { STUB } from "./stub.ts";

/** What one step left on screen. */
export interface Snapshot {
  i: number;
  label: string;
  scroll: string;
  text: string;
  focus: string;
  /** The focused input's value (an input's text isn't in the page's text). */
  input?: string;
  selected: string[];
  calls: string[];
  dom: string;
  shot?: string;
}

export interface Trace {
  steps: Snapshot[];
  errors: string[];
  /** The features usage counted during the run. */
  used: string[];
}

export interface DriveOptions {
  /** The built renderer: apps/sidebar/out/renderer. */
  root: string;
  height?: number;
  shots?: boolean;
}

const CHROME = process.env.CHROME ?? "/usr/bin/google-chrome-stable";
const TYPES: Partial<Record<string, string>> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
};
const START = "2026-10-03T15:00:00.000Z";
/** Where the record was made (neutron's zone): 9am, a Saturday. */
const ZONE = "America/Denver";

const sha = (data: string | Buffer) => createHash("sha1").update(data).digest("hex").slice(0, 12);

async function serve(page: Page, root: string): Promise<void> {
  await page.route("http://sidebar.test/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const file = path === "/" ? "index.html" : path;
    await route.fulfill({
      body: readFileSync(join(root, file)),
      contentType: TYPES[extname(file)] ?? "application/octet-stream",
    });
  });
}

async function open(o: DriveOptions, errors: string[]): Promise<{ page: Page; close: () => Promise<void> }> {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const page = await browser.newPage({ viewport: { width: 340, height: o.height ?? 820 }, timezoneId: ZONE });
  await page.clock.install({ time: new Date(Date.parse(START) - 1000) });
  await page.clock.pauseAt(new Date(START)); // from here, time moves only with runFor
  // CodeMirror reads the platform when it loads: be a Mac, so Mod is ⌘ as on photon.
  await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "platform", { get: () => "MacIntel" }));
  for (const install of STUB) await page.addInitScript(install);
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning") errors.push(`console.${m.type()}: ${m.text()}`);
  });
  await serve(page, o.root);
  await page.goto("http://sidebar.test/");
  await settle(page, 500);
  return { page, close: () => browser.close() };
}

async function settle(page: Page, ms: number): Promise<void> {
  await page.waitForTimeout(10);
  await page.clock.runFor(ms);
  await page.waitForTimeout(10);
}

/** The log's stand-in space for rows out of view (inview.svelte.ts) is guessed from the rows
 *  measured so far, and the browser measures them on its own time, so wait (real time: the frozen
 *  clock stays where it is) until that space and the scroll stop changing. */
async function measured(page: Page): Promise<void> {
  const space = (): Promise<string> =>
    page.evaluate(() => {
      const main = document.querySelector("main");
      const stands = main ? [...main.querySelectorAll("div[style^='height']")] : [];
      return `${stands.map((d) => d.getAttribute("style") ?? "").join()} ${String(main?.scrollTop ?? 0)}`;
    });
  let last = await space();
  for (let n = 0; n < 20; n++) {
    await page.waitForTimeout(16);
    const now = await space();
    if (now === last) return;
    last = now;
  }
}

/** Keys pressed only if `when` (code, in the page) holds. */
async function keysIf(page: Page, a: { keysIf: string[]; when: string }): Promise<void> {
  if (await page.evaluate(a.when)) for (const key of a.keysIf) await page.keyboard.press(key);
}

/** Scroll the log up until `found` finds something (or it's at the top), in real time: the frozen
 *  clock doesn't move, so finding a row costs the steps after it no time. */
async function upTo(page: Page, found: string): Promise<void> {
  for (let n = 0; n < 20 && !(await page.evaluate(`!!(${found})`)); n++) {
    const top = Number(await page.evaluate(`(document.querySelector("main").scrollTop -= 400)`));
    await page.waitForTimeout(16);
    if (top <= 0) break;
  }
}

async function act(page: Page, a: Action): Promise<void> {
  if (process.env.BEHAVIOR_STEPS) console.error(`   ${JSON.stringify(a).slice(0, 120)}`);
  if ("upTo" in a) return upTo(page, a.upTo);
  if ("key" in a) await page.keyboard.press(a.key);
  else if ("type" in a) await page.keyboard.type(a.type);
  else if ("js" in a) await page.evaluate(a.js);
  else if ("keysIf" in a) await keysIf(page, a);
  else if ("click" in a) await page.click(a.click);
  else if ("clock" in a) await page.clock.fastForward(a.clock);
  await settle(page, "wait" in a ? a.wait : 60);
}

/** Read the page (runs in the browser, so everything it uses is inside it). */
function look() {
  const describe = (el: Element | null): string => {
    if (!el || el === document.body) return "body";
    const where = el.closest("footer")
      ? "composer"
      : el.closest("header,section")
        ? "header"
        : el.closest("main")
          ? "outline"
          : "";
    const placeholder = el instanceof HTMLInputElement && el.placeholder ? ` "${el.placeholder}"` : "";
    return `${el.tagName.toLowerCase()}${el.closest(".cm-editor") ? " in cm" : ""}${where ? " @" + where : ""}${placeholder}`;
  };
  // What only says how things were timed: the space standing in for rows out of view (inview: a
  // guess from the rows measured so far), and the editor's cursor blink (two names it alternates
  // between as it restarts).
  const steady = (el: Element, a: Attr): string => {
    if (a.name !== "style") return a.value;
    if (el.childNodes.length === 0 && /^height: [\d.]+px;$/.test(a.value)) return "height: (stand-in)";
    return a.value.replace("cm-blink2", "cm-blink");
  };
  const dom = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent?.trim() ? JSON.stringify(node.textContent) : "";
    if (!(node instanceof Element)) return "";
    const attrs = [...node.attributes]
      .filter((a) => a.name !== "data-row" && a.name !== "data-entry")
      .map((a) => `${a.name}=${JSON.stringify(steady(node, a))}`);
    return `<${node.tagName.toLowerCase()} ${attrs.join(" ")}>${[...node.childNodes].map(dom).join("")}</>`;
  };
  const app = document.getElementById("app");
  const active = document.activeElement;
  // The : line and the / bar's line are one-line editors, not inputs: the text, while it has the
  // keyboard.
  const line = active?.closest("[data-command-line], [data-filter-line]")?.querySelector(".cm-content")?.textContent;
  return {
    scroll: [...document.querySelectorAll("main, .scroll-quiet")].map((el) => Math.round(el.scrollTop)).join(","),
    text: app?.innerText ?? "",
    focus: describe(active),
    input: active instanceof HTMLInputElement ? active.value : (line ?? undefined),
    selected: [...document.querySelectorAll("[data-entry]")]
      .filter((el) => el.querySelector(":scope > div.absolute"))
      .map((el) => el.getAttribute("data-entry") ?? ""),
    dom: app ? dom(app) : "",
    calls: window.__test.calls.slice(),
  };
}

/** Ids made at runtime differ run to run; number them in order of appearance instead. */
function idNormalizer(): (s: string) => string {
  const ids = new Map<string, string>();
  return (s) =>
    s.replace(/[0-9A-HJKMNP-TV-Z]{26}/g, (id) => {
      if (!ids.has(id)) ids.set(id, `<id${String(ids.size)}>`);
      return ids.get(id) ?? id;
    });
}

export async function drive(o: DriveOptions): Promise<Trace> {
  const errors: string[] = [];
  const { page, close } = await open(o, errors);
  const norm = idNormalizer();
  const steps: Snapshot[] = [];
  let callsSeen = 0;
  for (const [i, step] of STEPS.entries()) {
    // BEHAVIOR_STEPS=1: say each step as it starts (to see which one a hang is in).
    if (process.env.BEHAVIOR_STEPS) console.error(`#${String(i)} ${step.label}`);
    for (const a of step.do) await act(page, a);
    await settle(page, 200);
    await page.waitForTimeout(50);
    await measured(page);
    const seen = await page.evaluate(look);
    const shot = o.shots ? sha(await page.screenshot()) : undefined;
    // (The renderer's own stall reports depend on how busy the machine is, not on the step.)
    const calls = seen.calls
      .slice(callsSeen)
      .filter((c) => !c.startsWith('report {"level":"warn","message":"stall:'))
      .map(norm);
    callsSeen = seen.calls.length;
    // BEHAVIOR_DOM=<dir>: each step's normalized DOM as <dir>/<i>.html (to see what a [dom] is).
    if (process.env.BEHAVIOR_DOM) writeFileSync(`${process.env.BEHAVIOR_DOM}/${String(i)}.html`, norm(seen.dom));
    steps.push({
      i,
      label: step.label,
      scroll: seen.scroll,
      text: norm(seen.text),
      focus: seen.focus,
      ...(seen.input ? { input: norm(seen.input) } : {}),
      selected: seen.selected.map(norm),
      calls,
      dom: sha(norm(seen.dom)),
      ...(shot ? { shot } : {}),
    });
  }
  // What's still counted goes out as it does when the keyboard leaves (after the last step).
  await page.evaluate(() => window.__test.emit("win:yielding", null));
  await settle(page, 60);
  const used = await page.evaluate(() => [...new Set(window.__test.usage)]);
  await close();
  return { steps, errors, used };
}
