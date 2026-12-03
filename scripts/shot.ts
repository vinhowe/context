#!/usr/bin/env node
// Fast local headless UI screenshot helper for agents (`pnpm shot agents --hash "#issues/ready" --out /tmp/after.png`).
// Starts an ephemeral Vite dev server on a free port when targeting `agents` or `canvas`,
// renders in headless Chrome via playwright-core, and saves a crisp PNG for `pnpm issue done --attach`.
import { spawn, type ChildProcess } from "node:child_process";
import { accessSync, constants, existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import {
  COLLECT_CHROME_TARGETS_EXPR,
  decodePng,
  formatInkReport,
  inspectPillInk,
  type ChromeTarget,
} from "./shot-inspect.ts";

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

interface PwPage {
  goto(url: string, opts?: { waitUntil?: string }): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
  keyboard: { press(key: string): Promise<void> };
  mouse: { click(x: number, y: number): Promise<void> };
  evaluate<T>(expr: string): Promise<T>;
  screenshot(opts: { path: string }): Promise<unknown>;
  locator(selector: string): { first(): { screenshot(opts: { path: string }): Promise<unknown> } };
}

interface PwBrowser {
  newPage(opts: Record<string, unknown>): Promise<PwPage>;
  close(): Promise<void>;
}

interface PwModule {
  chromium: { launch(opts: { headless: boolean; executablePath?: string; args?: string[] }): Promise<PwBrowser> };
}

const WEBGPU_LAUNCH_ARGS = [
  "--enable-unsafe-webgpu",
  "--use-gl=angle",
  "--use-angle=swiftshader",
  "--enable-features=Vulkan",
];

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

function freePort(): Promise<number> {
  return new Promise((ok, fail) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", fail);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => ok(port));
    });
  });
}

function resolvePlaywright(root: string): string {
  const pnpmDir = join(root, "node_modules/.pnpm");
  const entry = existsSync(pnpmDir)
    ? readdirSync(pnpmDir).find((name) => name.startsWith("playwright-core@"))
    : undefined;
  if (!entry) throw new Error("playwright-core not found in node_modules/.pnpm");
  return join(pnpmDir, entry, "node_modules/playwright-core/index.mjs");
}

function isExecutableFile(filePath: string): boolean {
  try {
    const resolved = realpathSync(filePath);
    if (!statSync(resolved).isFile()) return false;
    accessSync(resolved, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findPlaywrightCachedBrowsers(cacheDir: string): string[] {
  if (!existsSync(cacheDir)) return [];
  const entries = readdirSync(cacheDir);
  const pick = (prefix: string, rel: string): string[] =>
    entries
      .filter((n) => n.startsWith(prefix))
      .sort((a, b) => (Number(b.slice(prefix.length)) || 0) - (Number(a.slice(prefix.length)) || 0))
      .map((n) => join(cacheDir, n, rel))
      .filter(isExecutableFile);
  return [
    ...pick("chromium_headless_shell-", "chrome-headless-shell-linux64/chrome-headless-shell"),
    ...pick("chromium-", "chrome-linux64/chrome"),
  ];
}

export interface BrowserLaunchAttempt {
  executablePath?: string;
  extraArgs: string[];
}

function pushAttempt(
  attempts: BrowserLaunchAttempt[],
  seen: Set<string>,
  exe: string | undefined,
  sandbox: boolean,
): void {
  if (exe !== undefined) {
    if (seen.has(exe) || !isExecutableFile(exe)) return;
    seen.add(exe);
  }
  const base = exe ? { executablePath: exe } : {};
  attempts.push({ ...base, extraArgs: [] });
  if (sandbox) attempts.push({ ...base, extraArgs: ["--no-sandbox"] });
}

export function buildLaunchAttempts(
  env: NodeJS.ProcessEnv = process.env,
  cacheDir = env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), ".cache/ms-playwright"),
): BrowserLaunchAttempt[] {
  const attempts: BrowserLaunchAttempt[] = [];
  const seen = new Set<string>();
  if (env.CHROME_BIN) pushAttempt(attempts, seen, env.CHROME_BIN, true);
  // Prefer Playwright's modern Chromium (supports corner-shape, text-box-trim, WebGPU)
  // over potentially older system Chrome binaries, falling back to system installs last.
  pushAttempt(attempts, seen, undefined, true);
  for (const p of findPlaywrightCachedBrowsers(cacheDir)) pushAttempt(attempts, seen, p, true);
  for (const p of ["/usr/local/bin/google-chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"])
    pushAttempt(attempts, seen, p, false);
  return attempts;
}

export async function launchBrowser(pw: PwModule, attempts: readonly BrowserLaunchAttempt[]): Promise<PwBrowser> {
  const errors: string[] = [];
  for (const attempt of attempts) {
    try {
      return await pw.chromium.launch({
        headless: true,
        args: [...WEBGPU_LAUNCH_ARGS, ...attempt.extraArgs],
        ...(attempt.executablePath ? { executablePath: attempt.executablePath } : {}),
      });
    } catch (err) {
      errors.push(err instanceof Error ? (err.message.split("\n")[0] ?? "launch failed") : String(err));
    }
  }
  throw new Error(`Failed to launch Chromium:\n${errors.join("\n")}`);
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

function signalGroup(child: ChildProcess, sig: NodeJS.Signals): void {
  if (!child.pid) return;
  try {
    process.kill(-child.pid, sig);
  } catch {
    child.kill(sig);
  }
}

export async function stopChild(child: ChildProcess | null): Promise<void> {
  if (!child?.pid) return;
  signalGroup(child, "SIGTERM");
  for (let i = 0; i < 10 && isChildRunning(child); i++) await delay(50);
  if (isChildRunning(child)) {
    signalGroup(child, "SIGKILL");
    for (let i = 0; i < 6 && isChildRunning(child); i++) await delay(50);
  }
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
    const pw = (await import(pathToFileURL(resolvePlaywright(root)).href)) as PwModule;
    const browser = await launchBrowser(pw, buildLaunchAttempts());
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
        const targets: ChromeTarget[] = await page.evaluate(COLLECT_CHROME_TARGETS_EXPR);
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
