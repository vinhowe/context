#!/usr/bin/env node
// Fast local headless UI screenshot helper for agents (`pnpm shot agents --hash "#issues/ready" --out /tmp/after.png`).
// Starts an ephemeral Vite dev server on a free port when targeting `agents` or `canvas`,
// renders in headless Chrome via playwright-core, and saves a crisp PNG for `pnpm issue done --attach`.
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { buildLaunchAttempts, launchBrowser, launchChromium, type BrowserLaunchAttempt } from "./e2e/browser.ts";
import { freePort, stopChildProcess as stopChild } from "./e2e/harness.ts";
import {
  COLLECT_CHROME_TARGETS_EXPR,
  decodePng,
  formatInkReport,
  inspectPillInk,
  type ChromeTarget,
} from "./shot-inspect.ts";

export { buildLaunchAttempts, launchBrowser, stopChild, type BrowserLaunchAttempt };

interface ShotOptions {
  target: string;
  hash: string;
  keys: string[];
  clicks: { x: number; y: number }[];
  selector: string | null;
  out: string;
  width: number;
  height: number;
  dpr: number;
  coarse: boolean;
  inspect: boolean;
  waitMs: number;
  colorScheme: "dark" | "light";
}

const USAGE = [
  "Usage: pnpm shot <agents|canvas|http://...> [options]",
  '  --hash <hash>      URL hash (e.g. "#issues/verify")',
  '  --keys <k1,k2>     Comma-separated keys to press after load (e.g. "],n")',
  "  --click <x,y>      Click viewport coordinates after keys (repeatable)",
  "  --selector <css>   Capture only the first matching element",
  "  --out <path>       Output PNG path (default: /tmp/context-shot.png)",
  "  --width <px>       Viewport width (default: 1280)",
  "  --height <px>      Viewport height (default: 820)",
  "  --dpr <n>          Device scale factor (default: 2)",
  "  --coarse           Emulate coarse/touch primary pointer (mobile Web)",
  "  --inspect          Print rendered-ink optical margins/gaps for visible chrome pills",
  "  --wait <ms>        Settle delay after load (default: 1800)",
  "  --light            Use light color scheme (default: dark)",
].join("\n");

const VALUE_FLAGS: Partial<Record<string, (opts: ShotOptions, val: string) => unknown>> = {
  "--hash": (o, v) => Object.assign(o, { hash: v }),
  "--keys": (o, v) => Object.assign(o, { keys: v.split(",").filter(Boolean) }),
  "--click": (o, v) => {
    const [x = NaN, y = NaN] = v.split(",").map(Number);
    if (Number.isFinite(x) && Number.isFinite(y)) o.clicks.push({ x, y });
  },
  "--selector": (o, v) => Object.assign(o, { selector: v }),
  "--out": (o, v) => Object.assign(o, { out: resolve(v) }),
  "-o": (o, v) => Object.assign(o, { out: resolve(v) }),
  "--width": (o, v) => Object.assign(o, { width: Number(v) || 1280 }),
  "--height": (o, v) => Object.assign(o, { height: Number(v) || 820 }),
  "--dpr": (o, v) => Object.assign(o, { dpr: Number(v) || 2 }),
  "--wait": (o, v) => Object.assign(o, { waitMs: Number(v) || 1800 }),
};

function applyShotToken(opts: ShotOptions, argv: readonly string[], index: number): number {
  const arg = argv[index] ?? "";
  const setter = VALUE_FLAGS[arg];
  if (setter) {
    setter(opts, argv[index + 1] ?? "");
    return index + 1;
  }
  if (!arg.startsWith("-") && !opts.target) opts.target = arg;
  return index;
}

export function parseShotArgs(argv: readonly string[]): ShotOptions | null {
  if (argv.includes("--help") || argv.includes("-h")) return null;
  const opts: ShotOptions = {
    target: "",
    hash: "",
    keys: [],
    clicks: [],
    selector: null,
    out: "/tmp/context-shot.png",
    width: 1280,
    height: 820,
    dpr: 2,
    coarse: argv.includes("--coarse"),
    inspect: argv.includes("--inspect"),
    waitMs: 1800,
    colorScheme: argv.includes("--light") ? "light" : "dark",
  };
  for (let i = 0; i < argv.length; i++) i = applyShotToken(opts, argv, i);
  return opts.target ? opts : null;
}

const isChildRunning = (child: ChildProcess): boolean => child.exitCode === null && child.signalCode === null;

async function waitForHttp(url: string, child: ChildProcess, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isChildRunning(child)) throw new Error(`target server exited early (code ${String(child.exitCode)})`);
    try {
      const res = await fetch(url);
      await res.body?.cancel();
      if (res.ok || res.status < 500) return;
    } catch {
      // Starting up.
    }
    await delay(200);
  }
  throw new Error(`timed out waiting for ${url}`);
}

export async function startTargetServer(
  target: string,
  root: string,
  timeoutMs?: number,
): Promise<{ url: string; child: ChildProcess | null }> {
  if (/^https?:\/\//.test(target)) return { url: target, child: null };
  const pkg = target === "agents" ? "@context/agents" : target === "canvas" ? "@context/canvas-web" : null;
  if (!pkg) throw new Error(`unknown shot target "${target}" (use agents, canvas, or an http(s) URL)`);
  const port = await freePort();
  const baseArgs = ["--filter", pkg, "exec", "vite", "dev"];
  const netArgs = ["--port", String(port), "--host", "127.0.0.1", "--strictPort"];
  const child = spawn("pnpm", [...baseArgs, ...netArgs], {
    cwd: root,
    stdio: "ignore",
    detached: true,
    env: {
      ...process.env,
      PORT: String(port),
      T3_SERVER_URL: process.env.T3_SERVER_URL ?? "http://127.0.0.1:13874",
      CONTEXT_HUB_URL: process.env.CONTEXT_HUB_URL ?? process.env.NOTE_HUB_URL ?? "http://127.0.0.1:9330",
    },
  });
  const url = `http://127.0.0.1:${String(port)}/`;
  try {
    await waitForHttp(url, child, timeoutMs);
    return { url, child };
  } catch (err) {
    await stopChild(child);
    throw err;
  }
}

async function capture(opts: ShotOptions, root: string): Promise<void> {
  const { url, child } = await startTargetServer(opts.target, root);
  try {
    const browser = await launchChromium();
    try {
      const page = await browser.newPage({
        viewport: { width: opts.width, height: opts.height },
        colorScheme: opts.colorScheme,
        deviceScaleFactor: opts.dpr,
        ...(opts.coarse ? { hasTouch: true, isMobile: true } : {}),
      });
      const hash = opts.hash ? (opts.hash.startsWith("#") ? opts.hash : `#${opts.hash}`) : "";
      await page.goto(`${url}${hash}`, { waitUntil: "domcontentloaded" });
      await page.waitForTimeout(opts.waitMs);
      for (const key of opts.keys) {
        await page.keyboard.press(key);
        await page.waitForTimeout(300);
      }
      for (const pt of opts.clicks) {
        await page.mouse.click(pt.x, pt.y);
        await page.waitForTimeout(300);
      }
      if (opts.selector) await page.locator(opts.selector).first().screenshot({ path: opts.out });
      else await page.screenshot({ path: opts.out });
      console.log(opts.out);
      if (opts.inspect && !opts.selector) {
        const targets = await page.evaluate<ChromeTarget[]>(COLLECT_CHROME_TARGETS_EXPR);
        const png = decodePng(readFileSync(opts.out));
        const reports = targets.map((t) => inspectPillInk(png, t, opts.dpr)).filter((r) => r !== null);
        console.log(formatInkReport(reports));
      }
    } finally {
      await browser.close();
    }
  } finally {
    await stopChild(child);
  }
}

if (resolve(process.argv[1] ?? "") === import.meta.filename) {
  const opts = parseShotArgs(process.argv.slice(2));
  if (!opts) {
    console.log(USAGE);
    process.exitCode = process.argv.includes("--help") || process.argv.includes("-h") ? 0 : 1;
  } else {
    capture(opts, process.cwd()).catch((err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
  }
}
