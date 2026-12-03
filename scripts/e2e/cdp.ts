import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { mkDiskTempDir } from "../disk-tmp.ts";
import { resolveChromeBin } from "./chrome.ts";
import { freePort } from "./harness.ts";
import {
  asRecord,
  type CdpSession,
  isArray,
  isNumber,
  isRecord,
  isString,
  type PageLaunchOpts,
  parseJsonUnknown,
} from "./types.ts";

function findPageWsUrl(parsed: unknown): string | null {
  if (!isArray(parsed)) return null;
  for (const item of parsed) {
    if (isRecord(item) && item.type === "page" && isString(item.webSocketDebuggerUrl)) return item.webSocketDebuggerUrl;
  }
  return null;
}

async function waitForPageTarget(port: number, proc: ChildProcess, getStderr: () => string): Promise<string> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null || proc.signalCode !== null) {
      const tail = getStderr().trim();
      throw new Error(`Chrome exited early (${String(proc.exitCode ?? proc.signalCode)})${tail ? `: ${tail}` : ""}`);
    }
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const url = findPageWsUrl(await res.json());
      if (url) return url;
    } catch {
      // Chrome is still starting up.
    }
    await delay(120);
  }
  const tail = getStderr().trim();
  throw new Error(`Timed out waiting for Chrome DevTools target on port ${port}${tail ? ` (${tail})` : ""}`);
}

interface PendingCdpCall {
  method: string;
  settle: (err: Error | null, result?: Record<string, unknown>) => void;
}

function settleCdpResponse(msg: Record<string, unknown>, id: number, pending: Map<number, PendingCdpCall>): void {
  const call = pending.get(id);
  if (!call) return;
  pending.delete(id);
  if (isRecord(msg.error)) call.settle(new Error(`CDP ${call.method} failed: ${JSON.stringify(msg.error)}`));
  else call.settle(null, isRecord(msg.result) ? msg.result : {});
}

const FRAMEWORK_WARNING_RE =
  /\[svelte\]|https:\/\/svelte\.dev\/e\/|GPUValidationError|GPUOutOfMemoryError|uncapturederror/i;

function formatConsoleArgs(args: unknown): string {
  if (!Array.isArray(args)) return "";
  return args
    .map((arg) => {
      if (!isRecord(arg)) return String(arg);
      if (typeof arg.value === "string" || typeof arg.value === "number" || typeof arg.value === "boolean") {
        return String(arg.value);
      }
      return typeof arg.description === "string" ? arg.description : JSON.stringify(arg);
    })
    .join(" ");
}

function handleCdpEvent(msg: Record<string, unknown>, pending: Map<number, PendingCdpCall>, errors: string[]): void {
  if (isNumber(msg.id)) {
    settleCdpResponse(msg, msg.id, pending);
    return;
  }
  if (msg.method === "Runtime.exceptionThrown") {
    errors.push(`exception: ${JSON.stringify(msg.params ?? {})}`);
    return;
  }
  if (msg.method !== "Runtime.consoleAPICalled" || !isRecord(msg.params)) return;
  if (msg.params.type === "error") {
    errors.push(`console.error: ${JSON.stringify(msg.params.args ?? [])}`);
  } else if (msg.params.type === "warning") {
    const text = formatConsoleArgs(msg.params.args);
    if (FRAMEWORK_WARNING_RE.test(text)) errors.push(`console.warn: ${text}`);
  }
}

async function openCdpWebSocket(wsUrl: string, onCleanup: () => Promise<void>): Promise<CdpSession> {
  const ws = new WebSocket(wsUrl);
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve(), { once: true });
    ws.addEventListener("error", () => reject(new Error("CDP WebSocket connection failed")), { once: true });
  });
  let nextId = 1;
  const pending = new Map<number, PendingCdpCall>();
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
      pending.set(id, {
        method,
        settle: (err, result) => {
          clearTimeout(timer);
          if (err) reject(err);
          else resolve(result ?? {});
        },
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
  try {
    if (proc.pid) process.kill(-proc.pid, sig);
    else proc.kill(sig);
  } catch {
    proc.kill(sig);
  }
}

function waitForExit(proc: ChildProcess, timeoutMs: number): Promise<void> {
  if (proc.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const onExit = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      proc.removeListener("exit", onExit);
      resolve();
    }, timeoutMs);
    proc.once("exit", onExit);
  });
}

async function stopChrome(proc: ChildProcess, cleanupUserDataDir: () => void): Promise<void> {
  for (const sig of ["SIGTERM", "SIGKILL"] as const) {
    if (proc.exitCode !== null) break;
    signalGroup(proc, sig);
    await waitForExit(proc, 400);
  }
  cleanupUserDataDir();
}

function captureStderrTail(proc: ChildProcess): () => string {
  let buf = "";
  proc.stderr?.on("data", (chunk: Buffer) => {
    buf = (buf + chunk.toString("utf8")).slice(-2048);
  });
  proc.on("error", (err: Error) => {
    buf = `${buf}\nspawn error: ${err.message}`.slice(-2048);
  });
  return () => buf;
}

async function configureCdpPage(
  cdp: CdpSession,
  opts: PageLaunchOpts & { url: string },
  width: number,
  height: number,
): Promise<void> {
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
}

async function launchChromeSessionOnce(opts: PageLaunchOpts & { url: string }): Promise<CdpSession> {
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
  const proc = spawn(resolveChromeBin(), args, {
    stdio: ["ignore", "ignore", "pipe"],
    detached: true,
    env: { ...process.env, XDG_CONFIG_HOME: userDataDir, XDG_CACHE_HOME: userDataDir },
  });
  const getStderr = captureStderrTail(proc);
  try {
    const wsUrl = await waitForPageTarget(cdpPort, proc, getStderr);
    const cdp = await openCdpWebSocket(wsUrl, () => stopChrome(proc, cleanupUserDataDir));
    await configureCdpPage(cdp, opts, width, height);
    return cdp;
  } catch (err) {
    await stopChrome(proc, cleanupUserDataDir);
    throw err;
  }
}

export async function launchChromeSession(opts: PageLaunchOpts & { url: string }): Promise<CdpSession> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await launchChromeSessionOnce(opts);
    } catch (err) {
      lastErr = err;
      if (attempt === 0) await delay(150);
    }
  }
  throw lastErr;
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

export async function waitForSelector(
  cdp: Pick<CdpSession, "evalJson">,
  selector: string,
  timeoutMs = 8000,
): Promise<void> {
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
