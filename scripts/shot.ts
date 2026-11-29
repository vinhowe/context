#!/usr/bin/env node
// Fast local headless UI screenshot helper for agents (`pnpm shot agents --hash "#issues/ready" --out /tmp/after.png`).
// Starts an ephemeral Vite dev server on a free port when targeting `agents` or `canvas`,
// renders in headless Chrome via playwright-core, and saves a crisp PNG for `pnpm issue done --attach`.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

interface ShotOptions {
  target: string;
  hash: string;
  keys: string[];
  selector: string | null;
  out: string;
  width: number;
  height: number;
  waitMs: number;
  colorScheme: "dark" | "light";
}

interface PwPage {
  goto(url: string, opts?: { waitUntil?: string }): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
  keyboard: { press(key: string): Promise<void> };
  screenshot(opts: { path: string }): Promise<unknown>;
  locator(selector: string): { first(): { screenshot(opts: { path: string }): Promise<unknown> } };
}

interface PwBrowser {
  newPage(opts: { viewport: { width: number; height: number }; colorScheme: "dark" | "light" }): Promise<PwPage>;
  close(): Promise<void>;
}

interface PwModule {
  chromium: { launch(opts: { headless: boolean; executablePath?: string }): Promise<PwBrowser> };
}

const USAGE = `Usage: pnpm shot <agents|canvas|http://...> [options]

  --hash <hash>      URL hash (e.g. "#issues/verify")
  --keys <k1,k2>     Comma-separated keys to press after load (e.g. "],n")
  --selector <css>   Capture only the first matching element
  --out <path>       Output PNG path (default: /tmp/context-shot.png)
  --width <px>       Viewport width (default: 1280)
  --height <px>      Viewport height (default: 820)
  --wait <ms>        Settle delay after load (default: 1800)
  --light            Use light color scheme (default: dark)`;

const VALUE_FLAGS: Partial<Record<string, (opts: ShotOptions, val: string) => void>> = {
  "--hash": (opts, val) => {
    opts.hash = val;
  },
  "--keys": (opts, val) => {
    opts.keys = val.split(",").filter(Boolean);
  },
  "--selector": (opts, val) => {
    opts.selector = val;
  },
  "--out": (opts, val) => {
    opts.out = resolve(val);
  },
  "-o": (opts, val) => {
    opts.out = resolve(val);
  },
  "--width": (opts, val) => {
    opts.width = Number(val) || 1280;
  },
  "--height": (opts, val) => {
    opts.height = Number(val) || 820;
  },
  "--wait": (opts, val) => {
    opts.waitMs = Number(val) || 1800;
  },
};

function defaultShotOptions(light: boolean): ShotOptions {
  return {
    target: "",
    hash: "",
    keys: [],
    selector: null,
    out: "/tmp/context-shot.png",
    width: 1280,
    height: 820,
    waitMs: 1800,
    colorScheme: light ? "light" : "dark",
  };
}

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

function parseShotArgs(argv: readonly string[]): ShotOptions | null {
  if (argv.includes("--help") || argv.includes("-h")) return null;
  const opts = defaultShotOptions(argv.includes("--light"));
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

function findChrome(): string | undefined {
  const candidates = ["/usr/local/bin/google-chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"];
  return candidates.find((p) => existsSync(p));
}

async function waitForHttp(url: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok || res.status < 500) return;
    } catch {
      // Starting up.
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`timed out waiting for ${url}`);
}

async function startTargetServer(target: string, root: string): Promise<{ url: string; child: ChildProcess | null }> {
  if (/^https?:\/\//.test(target)) return { url: target, child: null };
  const pkg = target === "agents" ? "@context/agents" : target === "canvas" ? "@context/canvas-web" : null;
  if (!pkg) throw new Error(`unknown shot target "${target}" (use agents, canvas, or an http(s) URL)`);
  const port = await freePort();
  const child = spawn("pnpm", ["--filter", pkg, "dev"], {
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
  const url = `http://localhost:${String(port)}/`;
  await waitForHttp(url);
  return { url, child };
}

function stopChild(child: ChildProcess | null): void {
  if (!child?.pid) return;
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
}

async function capture(opts: ShotOptions, root: string): Promise<void> {
  const { url, child } = await startTargetServer(opts.target, root);
  try {
    const pw = (await import(pathToFileURL(resolvePlaywright(root)).href)) as PwModule;
    const chrome = findChrome();
    const browser = await pw.chromium.launch({ headless: true, ...(chrome ? { executablePath: chrome } : {}) });
    try {
      const page = await browser.newPage({
        viewport: { width: opts.width, height: opts.height },
        colorScheme: opts.colorScheme,
      });
      const hash = opts.hash ? (opts.hash.startsWith("#") ? opts.hash : `#${opts.hash}`) : "";
      await page.goto(`${url}${hash}`, { waitUntil: "domcontentloaded" });
      await page.waitForTimeout(opts.waitMs);
      for (const key of opts.keys) {
        await page.keyboard.press(key);
        await page.waitForTimeout(300);
      }
      if (opts.selector) await page.locator(opts.selector).first().screenshot({ path: opts.out });
      else await page.screenshot({ path: opts.out });
      console.log(opts.out);
    } finally {
      await browser.close();
    }
  } finally {
    stopChild(child);
  }
}

async function main(): Promise<void> {
  const opts = parseShotArgs(process.argv.slice(2));
  if (!opts) {
    console.log(USAGE);
    process.exitCode = process.argv.includes("--help") || process.argv.includes("-h") ? 0 : 1;
    return;
  }
  await capture(opts, process.cwd());
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
