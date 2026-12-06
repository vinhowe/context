// Drive one renderer build through the steps in headless Chrome and record what's visible after
// each: text, focus (and what's typed in a focused input), selection, calls into main, scroll, a
// normalized DOM (hashed), and optionally a screenshot hash. The clock is frozen, the time zone
// is pinned (days are local dates), the platform is a Mac (so Mod is ⌘), and window.sidebar is
// the stub, so runs are repeatable. Nothing sleeps: each action is followed by the page being
// quiet (quiet.ts), so a run is as fast as the page.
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
import "./dayplan.ts"; // and the Plan in time
import "./planning.ts"; // then planning by name (C)
import "./done.ts"; // and what's done today, under Done
import "./order.ts"; // and a thread in your order
import "./buffers.ts"; // and the day's, week's and month's buffers
import "./outliner.ts"; // and last, a thread as an outliner
import { QUIET } from "./quiet.ts";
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
  /** The built renderer (build.ts). */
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
  ".wasm": "application/wasm",
};
const START = "2026-11-21T15:00:00.000Z";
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
  // Painted as it's quiet, not at leisure: a screenshot is the same for the same page only if each
  // tile is drawn whole, not patched where it changed.
  const args = o.shots ? ["--disable-partial-raster"] : [];
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args });
  const page = await browser.newPage({ viewport: { width: 340, height: o.height ?? 820 }, timezoneId: ZONE });
  for (const install of QUIET) await page.context().addInitScript(install); // before the clock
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
  // Code-split main.ts mounts App asynchronously; wait for the outline to mount before settling.
  await page.waitForSelector("main");
  // Dev-review's floating pill sits over the composer chips at 340px and isn't part of sidebar behavior.
  await page.addStyleTag({ content: "[data-dev-overlay] { display: none !important; }" });
  await settle(page, 500);
  // (Until the store is open: LiveStore's boot runs on timers, which move only as the clock does.)
  for (let n = 0; n < 50 && (await page.evaluate(() => !!document.querySelector("[data-loading]"))); n++)
    await settle(page, 100);
  return { page, close: () => browser.close() };
}

/** Until what the browser does on its own time is done (quiet.ts): no sleeping, and the frozen
 *  clock stays where it is. */
const quiet = (page: Page): Promise<number> => page.evaluate(() => window.__quiet());

/** Quiet, the frozen clock moved on `ms` (each timer due by then firing), quiet. */
const settle = (page: Page, ms: number): Promise<number> => page.evaluate((m) => window.__settle(m), ms);

/** Keys pressed only if `when` (code, in the page) holds. */
async function keysIf(page: Page, a: { keysIf: string[]; when: string }): Promise<void> {
  if (await page.evaluate(a.when)) for (const key of a.keysIf) await page.keyboard.press(key);
}

/** Scroll the log up until `found` finds something (or it's at the top), in real time: the frozen
 *  clock doesn't move, so finding a row costs the steps after it no time. */
async function upTo(page: Page, found: string): Promise<void> {
  for (let n = 0; n < 20 && !(await page.evaluate(`!!(${found})`)); n++) {
    const top = Number(await page.evaluate(`(document.querySelector("main").scrollTop -= 400)`));
    await quiet(page);
    if (top <= 0) break;
  }
}

/** Until the store's facts are with the hub (the mode line counts none waiting), unless it's out of
 *  reach: what's due now run, the frozen clock where it is. */
async function synced(page: Page): Promise<void> {
  for (let n = 0; n < 100; n++) {
    const waiting = await page.evaluate(
      () => !!document.querySelector("[data-pending]") && !document.querySelector("[data-offline]"),
    );
    if (!waiting) return;
    await settle(page, 0); // (timers due now run; the clock stays where it is)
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
  await synced(page);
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
  // What only says how things were timed or where the tree lives: the space standing in for rows
  // out of view (inview: a guess from the rows measured so far), the editor's cursor blink (two
  // names it alternates between as it restarts), and Svelte's scoped CSS hashes (which hash the
  // absolute path for workspace packages outside Vite's root, so they differ across worktrees).
  const steady = (el: Element, a: Attr): string => {
    if (a.name === "class") {
      return a.value
        .split(/\s+/)
        .filter((token) => token && !/^svelte-[a-z0-9]+$/.test(token))
        .join(" ");
    }
    if (a.name !== "style") return a.value;
    if (el.childNodes.length === 0 && /^height: [\d.]+px;$/.test(a.value)) return "height: (stand-in)";
    return a.value.replace("cm-blink2", "cm-blink");
  };
  const dom = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent?.trim() ? JSON.stringify(node.textContent) : "";
    if (!(node instanceof Element) || node.hasAttribute("data-dev-overlay")) return "";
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
    selected: [...document.querySelectorAll("[data-entry][data-selected]")].map(
      (el) => el.getAttribute("data-entry") ?? "",
    ),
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

/** Fail loudly instead of hanging forever if the renderer freezes inside a step. */
function withStepTimeout<T>(work: Promise<T>, label: string, ms = 10_000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`step timed out after ${String(ms)}ms: ${label}`)), ms);
    work.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

async function runStep(page: Page, step: (typeof STEPS)[number], i: number, errors: string[]): Promise<void> {
  for (const a of step.do) {
    await act(page, a).catch((e: unknown) => {
      if (!process.env.BEHAVIOR_GO_ON) throw e;
      errors.push(`#${String(i)} ${String(e).split("\n")[0] ?? ""}`);
    });
  }
  await settle(page, 200);
  await synced(page); // (the settle can bring the hub back in reach, and what was waiting goes)
  await page.evaluate(() => window.__hover());
}

export async function drive(o: DriveOptions): Promise<Trace> {
  const errors: string[] = [];
  const { page, close } = await open(o, errors);
  const norm = idNormalizer();
  const steps: Snapshot[] = [];
  let callsSeen = 0;
  try {
    for (const [i, step] of STEPS.entries()) {
      // BEHAVIOR_STEPS=1: say each step as it starts (to see which one a hang is in).
      if (process.env.BEHAVIOR_STEPS) console.error(`#${String(i)} ${step.label}`);
      await withStepTimeout(runStep(page, step, i, errors), `#${String(i)} ${step.label}`);
      const seen = await withStepTimeout(page.evaluate(look), `#${String(i)} look`);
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
    return { steps, errors, used };
  } finally {
    await close();
  }
}
