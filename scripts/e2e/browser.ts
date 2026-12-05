import { accessSync, constants, existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, type Browser, type Page } from "playwright-core";

const WEBGPU_LAUNCH_ARGS = [
  "--enable-unsafe-webgpu",
  "--use-gl=angle",
  "--use-angle=swiftshader",
  "--enable-features=Vulkan",
] as const;

const FRAMEWORK_WARNING_RE =
  /\[svelte\]|https:\/\/svelte\.dev\/e\/|GPUValidationError|GPUOutOfMemoryError|uncapturederror/i;

export interface BrowserLaunchAttempt {
  executablePath?: string;
  extraArgs: string[];
}

export interface ChromiumLauncher<B = Browser> {
  chromium: {
    launch(opts: { headless: boolean; executablePath?: string; args?: string[] }): Promise<B>;
  };
}

export interface BrowserSession {
  page: Page;
  errors: string[];
  evalJson: <T>(expression: string) => Promise<T>;
  close: () => Promise<void>;
}

export interface PageLaunchOpts {
  url: string;
  width?: number;
  height?: number;
  dpr?: number;
  mobile?: boolean;
  dark?: boolean;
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

function findPlaywrightChrome(cacheDir: string): string[] {
  if (!existsSync(cacheDir)) return [];
  const entries = readdirSync(cacheDir);
  const pick = (prefix: string, rel: string): string[] =>
    entries
      .filter((n) => n.startsWith(prefix))
      .sort((a, b) => (Number(b.slice(prefix.length)) || 0) - (Number(a.slice(prefix.length)) || 0))
      .map((n) => join(cacheDir, n, rel));
  return [
    ...pick("chromium_headless_shell-", "chrome-headless-shell-linux64/chrome-headless-shell"),
    ...pick("chromium-", "chrome-linux64/chrome"),
  ];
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
  for (const p of findPlaywrightChrome(cacheDir)) pushAttempt(attempts, seen, p, true);
  for (const p of ["/usr/local/bin/google-chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"])
    pushAttempt(attempts, seen, p, false);
  return attempts;
}

export async function launchBrowser<B>(pw: ChromiumLauncher<B>, attempts: readonly BrowserLaunchAttempt[]): Promise<B> {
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

export function launchChromium(attempts: readonly BrowserLaunchAttempt[] = buildLaunchAttempts()): Promise<Browser> {
  return launchBrowser({ chromium }, attempts);
}

function attachErrorListeners(page: Page, errors: string[]): void {
  page.on("pageerror", (err) => {
    errors.push(`exception: ${err.message}`);
  });
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      errors.push(`console.error: ${msg.text()}`);
    } else if (msg.type() === "warning" && FRAMEWORK_WARNING_RE.test(msg.text())) {
      errors.push(`console.warn: ${msg.text()}`);
    }
  });
}

async function navigateWithRetry(page: Page, url: string): Promise<void> {
  try {
    await page.goto(url, { waitUntil: "domcontentloaded" });
  } catch {
    await delay(150);
    await page.goto(url, { waitUntil: "domcontentloaded" });
  }
}

export async function launchBrowserSession(opts: PageLaunchOpts): Promise<BrowserSession> {
  const browser = await launchChromium();
  try {
    const page = await browser.newPage({
      viewport: { width: opts.width ?? 1024, height: opts.height ?? 720 },
      deviceScaleFactor: opts.dpr ?? (opts.mobile ? 3 : 1),
      colorScheme: opts.dark === false ? "light" : "dark",
      ...(opts.mobile ? { isMobile: true, hasTouch: true } : {}),
    });
    const errors: string[] = [];
    attachErrorListeners(page, errors);
    await navigateWithRetry(page, opts.url);
    return {
      page,
      errors,
      evalJson: <T>(expression: string): Promise<T> => page.evaluate<T>(expression),
      close: () => browser.close(),
    };
  } catch (err) {
    await browser.close();
    throw err;
  }
}

export async function waitForAttached(page: Page, selector: string, timeout = 8000): Promise<void> {
  await page.waitForSelector(selector, { state: "attached", timeout });
}

export async function dragMouse(page: Page, points: readonly { x: number; y: number }[]): Promise<void> {
  const first = points[0];
  if (!first) return;
  await page.mouse.move(first.x, first.y);
  await page.mouse.down();
  for (const pt of points.slice(1)) {
    await page.mouse.move(pt.x, pt.y);
    await delay(20);
  }
  await page.mouse.up();
  await delay(100);
}

async function checkBootReload(session: BrowserSession, startedAt: number, retried: boolean): Promise<boolean> {
  const nonFetch = session.errors.find((e) => !e.includes("Failed to fetch"));
  if (nonFetch) throw new Error(`WASM boot error: ${nonFetch}`);
  if (retried) return false;
  const hasFetchErr = session.errors.some((e) => e.includes("Failed to fetch"));
  const bodyEmpty =
    Date.now() - startedAt > 10_000 && (await session.evalJson<string>(`document.body?.innerText ?? ""`)) === "";
  if (!hasFetchErr && !bodyEmpty) return false;
  session.errors.length = 0;
  await session.page.reload({ waitUntil: "domcontentloaded" });
  await delay(200);
  return true;
}

export async function waitForCanvasBoot(session: BrowserSession, timeoutMs = 20_000): Promise<void> {
  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  let retried = false;
  while (Date.now() < deadline) {
    if (await checkBootReload(session, startedAt, retried)) {
      retried = true;
      continue;
    }
    const ready = await session.evalJson<boolean>(
      `Boolean(document.querySelector("canvas")) && document.querySelector("[data-sync-status]")?.getAttribute("data-sync-status") === "online"`,
    );
    if (ready) {
      await delay(150);
      return;
    }
    await delay(150);
  }
  const snippet = await session.evalJson<string>(`(document.body?.innerText ?? "").slice(0, 200)`);
  throw new Error(
    `Timed out waiting for WASM boot (body=${JSON.stringify(snippet)}); errors=${session.errors.join("; ")}`,
  );
}
