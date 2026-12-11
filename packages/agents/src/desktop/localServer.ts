/**
 * Attaches to or spawns a persistent pinned local T3 Code server on loopback:
 * reuses any live `t3` daemon owning `t3Home` (read from `userdata/server-runtime.json`),
 * otherwise spawns a detached `t3 serve` process that outlives Electron restarts and quits,
 * and authenticates via `t3 auth pairing create` + bearer-session exchange.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { bootstrapRemoteBearerSession } from "@t3tools/client-runtime/authorization";
import { PRIMARY_LOCAL_ENVIRONMENT_ID, type DesktopEnvironmentBootstrap } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { FetchHttpClient } from "effect/http";

const DEFAULT_LOCAL_PORT = 3773;
const READY_PATH = "/.well-known/t3/environment";
const READY_TIMEOUT_MS = 45_000;
const READY_INTERVAL_MS = 150;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost"]);

/** Read the exact `t3` server version from the `package.json` next to `t3/bin/t3.mjs`. */
export function resolveT3VersionFromLauncher(t3LauncherPath: string): string {
  const pkgPath = join(dirname(t3LauncherPath), "..", "package.json");
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(pkgPath, "utf8"));
  } catch (cause) {
    throw new Error(`Could not read t3 package manifest at ${pkgPath}: ${String(cause)}`, { cause });
  }
  if (
    typeof parsed === "object" &&
    parsed !== null &&
    "version" in parsed &&
    typeof parsed.version === "string" &&
    parsed.version.trim().length > 0
  ) {
    return parsed.version.trim();
  }
  throw new Error(`Invalid or missing "version" field in ${pkgPath}.`);
}

export interface LocalT3ServerOptions {
  /** Absolute path to `t3/bin/t3.mjs` launcher (used once to download the native binary if absent). */
  readonly t3LauncherPath: string;
  /** Exact `t3` server version (defaults to the `version` in `t3/package.json` beside `t3LauncherPath`). */
  readonly t3Version?: string | undefined;
  /** T3 state directory (`t3Home`, e.g. `~/.t3`). */
  readonly t3Home: string;
  /** Shared runtime cache root where `runtime/versions/<ver>/t3` lives (defaults to `~/.t3`). */
  readonly runtimeHome?: string | undefined;
  readonly log?: ((line: string) => void) | undefined;
}

interface LiveRuntimeRecord {
  readonly pid: number;
  readonly origin: string;
}

/** Ensure common macOS/Linux user tool paths exist even when Electron launches under launchd. */
function buildChildEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const home = homedir();
  const extras = [
    join(home, ".local/bin"),
    join(home, "Library/pnpm/bin"),
    join(home, ".cargo/bin"),
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
  ];
  const sep = process.platform === "win32" ? ";" : ":";
  const current = (base.PATH ?? "").split(sep).filter(Boolean);
  const merged = [...new Set([...current, ...extras])];
  return { ...base, PATH: merged.join(sep) };
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err instanceof Error && "code" in err && err.code === "EPERM";
  }
}

function parseRuntimeRecord(raw: string): LiveRuntimeRecord | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const rec = parsed as Record<string, unknown>;
    if (typeof rec.pid !== "number" || !Number.isInteger(rec.pid) || rec.pid <= 0) return null;
    if (typeof rec.origin !== "string") return null;
    const url = new URL(rec.origin);
    if (url.protocol !== "http:" || !LOOPBACK_HOSTS.has(url.hostname)) return null;
    return { pid: rec.pid, origin: url.origin };
  } catch {
    return null;
  }
}

async function probeReady(httpBaseUrl: string): Promise<boolean> {
  try {
    const response = await fetch(`${httpBaseUrl}${READY_PATH}`, { signal: AbortSignal.timeout(1_000) });
    return response.ok;
  } catch {
    return false;
  }
}

async function findLiveServer(t3Home: string): Promise<string | null> {
  const runtimePath = join(t3Home, "userdata", "server-runtime.json");
  if (!existsSync(runtimePath)) return null;
  let raw: string;
  try {
    raw = readFileSync(runtimePath, "utf8");
  } catch {
    return null;
  }
  const record = parseRuntimeRecord(raw);
  if (!record || !isProcessAlive(record.pid)) return null;
  return (await probeReady(record.origin)) ? record.origin : null;
}

function tryBindPort(port: number): Promise<number | null> {
  return new Promise((resolve) => {
    const server = createServer();
    server.unref();
    server.once("error", () => resolve(null));
    server.listen(port, "127.0.0.1", () => {
      const addr = server.address();
      const bound = addr && typeof addr !== "string" ? addr.port : null;
      server.close(() => resolve(bound));
    });
  });
}

async function pickLoopbackPort(): Promise<number> {
  const preferred = await tryBindPort(DEFAULT_LOCAL_PORT);
  if (preferred !== null) return preferred;
  const ephemeral = await tryBindPort(0);
  if (ephemeral !== null) return ephemeral;
  throw new Error("Could not reserve a loopback port for local T3 server.");
}

function binaryPathIn(runtimeHome: string, version: string): string {
  const exe = process.platform === "win32" ? "t3.exe" : "t3";
  return join(runtimeHome, "runtime", "versions", version, exe);
}

function isBinaryInstalled(runtimeHome: string, version: string): boolean {
  const dir = join(runtimeHome, "runtime", "versions", version);
  try {
    return (
      existsSync(binaryPathIn(runtimeHome, version)) &&
      readFileSync(join(dir, ".install-complete"), "utf8").trim() === version
    );
  } catch {
    return false;
  }
}

async function ensureT3Binary(
  launcherPath: string,
  version: string,
  runtimeHome: string,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  const bin = binaryPathIn(runtimeHome, version);
  if (isBinaryInstalled(runtimeHome, version)) return bin;
  mkdirSync(runtimeHome, { recursive: true });
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, [launcherPath, "--version"], {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...env, ELECTRON_RUN_AS_NODE: "1", T3CODE_HOME: runtimeHome },
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`t3 runtime install failed (${String(code)}): ${stderr.trim()}`));
    });
  });
  return bin;
}

function spawnDetachedServer(binary: string, t3Home: string, port: number, env: NodeJS.ProcessEnv): ChildProcess {
  const logsDir = join(t3Home, "userdata", "logs");
  mkdirSync(logsDir, { recursive: true });
  const logFd = openSync(join(logsDir, "context-local-server.log"), "a");
  try {
    const child = spawn(binary, ["serve", "--host", "127.0.0.1", "--port", String(port), "--base-dir", t3Home], {
      detached: true,
      stdio: ["ignore", logFd, logFd],
      env: { ...env, T3CODE_HOME: t3Home },
    });
    child.unref();
    return child;
  } finally {
    closeSync(logFd);
  }
}

async function waitForLocalServer(httpBaseUrl: string, t3Home: string, child: ChildProcess): Promise<string> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await probeReady(httpBaseUrl)) return httpBaseUrl;
    if (child.exitCode !== null) {
      // Another T3 instance (e.g. T3 Desktop or boot service) may have won the home lock concurrently.
      const existing = await findLiveServer(t3Home);
      if (existing) return existing;
      throw new Error(`Local T3 server exited early with code ${String(child.exitCode)}.`);
    }
    await new Promise((resolve) => setTimeout(resolve, READY_INTERVAL_MS));
  }
  throw new Error(`Timed out waiting for local T3 server at ${httpBaseUrl}${READY_PATH}.`);
}

function extractPairingCredential(stdout: string): string {
  const trimmed = stdout.trim();
  const candidates = [trimmed, trimmed.slice(trimmed.indexOf("{"))];
  for (const text of candidates) {
    if (!text.startsWith("{")) continue;
    try {
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed === "object" && parsed !== null && "credential" in parsed) {
        const cred = parsed.credential;
        if (typeof cred === "string" && cred.trim().length > 0) return cred.trim();
      }
    } catch {
      // Try next slice.
    }
  }
  throw new Error(`t3 auth pairing create returned unexpected output: ${trimmed.slice(0, 200)}`);
}

function createPairingCredential(binary: string, t3Home: string, env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, ["auth", "pairing", "create", "--base-dir", t3Home, "--label", "Context", "--json"], {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...env, T3CODE_HOME: t3Home },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code !== 0) {
        reject(new Error(`t3 auth pairing create failed (${String(code)}): ${stderr.trim()}`));
        return;
      }
      try {
        resolve(extractPairingCredential(stdout));
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  });
}

function exchangeBearerToken(httpBaseUrl: string, credential: string): Promise<string> {
  return Effect.runPromise(
    bootstrapRemoteBearerSession({
      httpBaseUrl,
      credential,
      clientMetadata: { label: "Context Agents", deviceType: "desktop", surface: "desktop" },
    }).pipe(
      Effect.map((session) => session.access_token),
      Effect.provide(FetchHttpClient.layer),
    ),
  );
}

export class LocalT3Server {
  private readonly options: LocalT3ServerOptions;
  private readonly t3Version: string;
  private binaryPath: string | null = null;
  private bootstrap: DesktopEnvironmentBootstrap | null = null;
  private bearerToken: string | null = null;
  private starting: Promise<void> | null = null;

  constructor(options: LocalT3ServerOptions) {
    this.options = options;
    this.t3Version = options.t3Version ?? resolveT3VersionFromLauncher(options.t3LauncherPath);
  }

  getBootstraps(): readonly DesktopEnvironmentBootstrap[] {
    return this.bootstrap ? [this.bootstrap] : [];
  }

  async start(): Promise<void> {
    if (this.bootstrap?.httpBaseUrl && (await probeReady(this.bootstrap.httpBaseUrl))) return;
    await (this.starting ??= this.attachOrLaunch().finally(() => {
      this.starting = null;
    }));
  }

  async getBearerToken(): Promise<string> {
    if (this.bearerToken && this.bootstrap?.httpBaseUrl && (await probeReady(this.bootstrap.httpBaseUrl))) {
      return this.bearerToken;
    }
    this.bearerToken = null;
    await this.start();
    if (!this.bootstrap?.httpBaseUrl || !this.binaryPath) {
      throw new Error("Local T3 server is not running.");
    }
    const credential = await createPairingCredential(this.binaryPath, this.options.t3Home, buildChildEnv());
    const token = await exchangeBearerToken(this.bootstrap.httpBaseUrl, credential);
    this.bearerToken = token;
    return token;
  }

  /** Detaches without stopping the persistent local T3 daemon so in-flight sessions survive frontend restarts. */
  stop(): Promise<void> {
    this.bootstrap = null;
    this.bearerToken = null;
    return Promise.resolve();
  }

  private recordBootstrap(httpBaseUrl: string, mode: "attached" | "started"): void {
    this.bearerToken = null;
    this.bootstrap = {
      id: PRIMARY_LOCAL_ENVIRONMENT_ID,
      label: "Local",
      httpBaseUrl,
      wsBaseUrl: httpBaseUrl.replace(/^http/i, "ws"),
    };
    this.options.log?.(`[agents] local T3 server ${mode} on ${httpBaseUrl}`);
  }

  private async attachOrLaunch(): Promise<void> {
    const env = buildChildEnv();
    const runtimeHome = this.options.runtimeHome ?? join(homedir(), ".t3");
    const binary = await ensureT3Binary(this.options.t3LauncherPath, this.t3Version, runtimeHome, env);
    this.binaryPath = binary;
    mkdirSync(this.options.t3Home, { recursive: true });

    const existing = await findLiveServer(this.options.t3Home);
    if (existing) {
      this.recordBootstrap(existing, "attached");
      return;
    }

    const port = await pickLoopbackPort();
    const child = spawnDetachedServer(binary, this.options.t3Home, port, env);
    const httpBaseUrl = await waitForLocalServer(`http://127.0.0.1:${String(port)}`, this.options.t3Home, child);
    this.recordBootstrap(httpBaseUrl, "started");
  }
}
