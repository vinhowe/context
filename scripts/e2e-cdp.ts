import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { mkDiskTempDir } from "./disk-tmp.ts";
import { freePort } from "./e2e-harness.ts";
import {
  asRecord,
  type CdpSession,
  isArray,
  isNumber,
  isRecord,
  isString,
  type PageLaunchOpts,
  parseJsonUnknown,
} from "./e2e-types.ts";

const CHROME_BIN = process.env.CHROME_BIN ?? "/usr/local/bin/google-chrome";

function findPageWsUrl(parsed: unknown): string | null {
  if (!isArray(parsed)) return null;
  for (const item of parsed) {
    if (isRecord(item) && item.type === "page" && isString(item.webSocketDebuggerUrl)) {
      return item.webSocketDebuggerUrl;
    }
  }
  return null;
}

async function waitForPageTarget(port: number): Promise<string> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const url = findPageWsUrl(await res.json());
      if (url) return url;
    } catch {
      // Chrome is still starting up.
    }
    await delay(120);
  }
  throw new Error(`Timed out waiting for Chrome DevTools target on port ${port}`);
}

function handleCdpEvent(
  msg: Record<string, unknown>,
  pending: Map<number, (result: Record<string, unknown>) => void>,
  errors: string[],
): void {
  if (isNumber(msg.id)) {
    const resolve = pending.get(msg.id);
    if (resolve) {
      pending.delete(msg.id);
      resolve(isRecord(msg.result) ? msg.result : {});
    }
    return;
  }
  if (msg.method === "Runtime.exceptionThrown") {
    errors.push(`exception: ${JSON.stringify(msg.params ?? {})}`);
    return;
  }
  if (msg.method === "Runtime.consoleAPICalled" && isRecord(msg.params) && msg.params.type === "error") {
    errors.push(`console.error: ${JSON.stringify(msg.params.args ?? [])}`);
  }
}

async function openCdpWebSocket(wsUrl: string, onCleanup: () => Promise<void>): Promise<CdpSession> {
  const ws = new WebSocket(wsUrl);
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve(), { once: true });
    ws.addEventListener("error", () => reject(new Error("CDP WebSocket connection failed")), { once: true });
  });
  let nextId = 1;
  const pending = new Map<number, (result: Record<string, unknown>) => void>();
  const errors: string[] = [];

  ws.addEventListener("message", (ev) => {
    const msg = asRecord(parseJsonUnknown(String(ev.data), "CDP message"), "CDP message");
    handleCdpEvent(msg, pending, errors);
  });

  const send = (method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP timeout on ${method}`));
      }, 8000);
      pending.set(id, (result) => {
        clearTimeout(timer);
        resolve(result);
      });
      ws.send(JSON.stringify({ id, method, params }));
    });

  const evalJson = async <T>(expression: string, guard?: (v: unknown) => v is T): Promise<T> => {
    const res = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    const inner = isRecord(res.result) ? res.result : {};
    const val: unknown = inner.value;
    if (guard && !guard(val)) {
      throw new Error(`CDP evalJson guard failed for expression: ${expression.slice(0, 80)}`);
    }
    return val as T;
  };

  return {
    send,
    evalJson,
    errors,
    close: async () => {
      try {
        await Promise.race([send("Browser.close"), delay(300)]);
      } catch {
        // Fallback to process termination below.
      }
      ws.close();
      await onCleanup();
    },
  };
}

function signalGroup(proc: ChildProcess, sig: NodeJS.Signals): void {
  if (proc.pid) {
    try {
      process.kill(-proc.pid, sig);
      return;
    } catch {
      // Fallback to direct child signal if process group already exited.
    }
  }
  proc.kill(sig);
}

function waitForExit(proc: ChildProcess, timeoutMs: number): Promise<void> {
  if (proc.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      proc.removeListener("exit", onExit);
      resolve();
    }, timeoutMs);
    const onExit = (): void => {
      clearTimeout(timer);
      resolve();
    };
    proc.once("exit", onExit);
  });
}

async function stopChrome(proc: ChildProcess, cleanupUserDataDir: () => void): Promise<void> {
  if (proc.exitCode === null) {
    signalGroup(proc, "SIGTERM");
    await waitForExit(proc, 400);
  }
  if (proc.exitCode === null) {
    signalGroup(proc, "SIGKILL");
    await waitForExit(proc, 400);
  }
  cleanupUserDataDir();
}

export async function launchChromeSession(opts: PageLaunchOpts & { url: string }): Promise<CdpSession> {
  const width = opts.width ?? 1024;
  const height = opts.height ?? 720;
  const cdpPort = await freePort();
  const { dir: userDataDir, cleanup: cleanupUserDataDir } = mkDiskTempDir("canvas-e2e-chrome-");
  const args = [
    "--headless=new",
    "--enable-unsafe-webgpu",
    "--use-gl=angle",
    "--use-angle=swiftshader",
    "--enable-features=Vulkan",
    "--no-sandbox",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-crash-reporter",
    "--no-crash-upload",
    `--user-data-dir=${userDataDir}`,
    `--window-size=${width},${height}`,
    `--remote-debugging-port=${cdpPort}`,
    ...(opts.dark !== false ? ["--force-dark-mode"] : []),
    "about:blank",
  ];
  const proc = spawn(CHROME_BIN, args, { stdio: "ignore", detached: true });
  try {
    const wsUrl = await waitForPageTarget(cdpPort);
    const cdp = await openCdpWebSocket(wsUrl, () => stopChrome(proc, cleanupUserDataDir));
    await cdp.send("Runtime.enable");
    await cdp.send("Page.enable");
    if (opts.mobile) {
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width,
        height,
        deviceScaleFactor: opts.dpr ?? 3,
        mobile: true,
      });
      await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    }
    const nav = await cdp.send("Page.navigate", { url: opts.url });
    if (isString(nav.errorText) && nav.errorText.length > 0) {
      await delay(150);
      await cdp.send("Page.navigate", { url: opts.url });
    }
    return cdp;
  } catch (err) {
    await stopChrome(proc, cleanupUserDataDir);
    throw err;
  }
}

export async function waitForCondition(
  fn: () => Promise<boolean>,
  label: string,
  timeoutMs = 5000,
  intervalMs = 80,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await delay(intervalMs);
  }
  throw new Error(`Timed out waiting for condition: ${label}`);
}

export async function waitForSelector(cdp: CdpSession, selector: string, timeoutMs = 8000): Promise<void> {
  await waitForCondition(
    () => cdp.evalJson<boolean>(`Boolean(document.querySelector(${JSON.stringify(selector)}))`),
    `selector: ${selector}`,
    timeoutMs,
    100,
  );
}

async function checkBootReload(cdp: CdpSession, startedAt: number, retried: boolean): Promise<boolean> {
  const nonFetch = cdp.errors.find((e) => !e.includes("Failed to fetch"));
  if (nonFetch) throw new Error(`WASM boot error: ${nonFetch}`);
  if (retried) return false;
  const hasFetchErr = cdp.errors.some((e) => e.includes("Failed to fetch"));
  const bodyEmpty =
    Date.now() - startedAt > 10_000 && (await cdp.evalJson<string>(`document.body?.innerText ?? ""`)) === "";
  if (!hasFetchErr && !bodyEmpty) return false;
  cdp.errors.length = 0;
  await cdp.send("Page.reload");
  await delay(200);
  return true;
}

export async function waitForCanvasBoot(cdp: CdpSession, timeoutMs = 20_000): Promise<void> {
  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  let retried = false;
  while (Date.now() < deadline) {
    if (await checkBootReload(cdp, startedAt, retried)) {
      retried = true;
      continue;
    }
    const ready = await cdp.evalJson<boolean>(
      `Boolean(document.querySelector("canvas")) && document.querySelector("[data-sync-status]")?.getAttribute("data-sync-status") === "online"`,
    );
    if (ready) {
      await delay(150);
      return;
    }
    await delay(150);
  }
  const snippet = await cdp.evalJson<string>(`(document.body?.innerText ?? "").slice(0, 200)`);
  throw new Error(`Timed out waiting for WASM boot (body=${JSON.stringify(snippet)}); errors=${cdp.errors.join("; ")}`);
}

export async function reloadAndWaitCanvas(cdp: CdpSession): Promise<void> {
  await cdp.send("Page.reload");
  await delay(200);
  await waitForCanvasBoot(cdp);
}

export async function captureScreenshot(cdp: CdpSession, outPath: string): Promise<string> {
  mkdirSync(dirname(outPath), { recursive: true });
  const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
  if (!isString(shot.data) || shot.data.length < 100) {
    throw new Error(`CDP Page.captureScreenshot returned empty payload for ${outPath}`);
  }
  writeFileSync(outPath, Buffer.from(shot.data, "base64"));
  return outPath;
}
