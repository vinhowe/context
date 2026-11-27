/**
 * Spawns and supervises a local T3 Code server (`t3@0.1.13`) in desktop mode (`--bootstrap-fd 3`),
 * mirroring T3 Code Desktop's own lifecycle: downloads/reuses the native `0.1.13` runtime binary,
 * writes the `DesktopBackendBootstrap` JSON envelope on fd 3, waits for readiness, and exchanges
 * the bootstrap token for a local bearer session.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Writable } from "node:stream";

import { bootstrapRemoteBearerSession } from "@t3tools/client-runtime/authorization";
import {
  PRIMARY_LOCAL_ENVIRONMENT_ID,
  type DesktopBackendBootstrap,
  type DesktopEnvironmentBootstrap,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { FetchHttpClient } from "effect/http";

export const T3_SERVER_VERSION = "0.1.13";
const READY_PATH = "/.well-known/t3/environment";
const READY_TIMEOUT_MS = 45_000;
const READY_INTERVAL_MS = 150;
const STOP_GRACE_MS = 4_000;

export interface LocalT3ServerOptions {
  /** Absolute path to `t3/bin/t3.mjs` launcher (used once to download the native binary if absent). */
  readonly t3LauncherPath: string;
  /** Isolated T3 state directory (`t3Home`, e.g. `~/.t3/context`). */
  readonly t3Home: string;
  /** Shared runtime cache root where `runtime/versions/<ver>/t3` lives (defaults to `~/.t3`). */
  readonly runtimeHome?: string | undefined;
  readonly log?: ((line: string) => void) | undefined;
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

function reserveLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close();
        reject(new Error("Could not reserve a loopback port for local T3 server."));
        return;
      }
      const { port } = addr;
      server.close(() => resolve(port));
    });
  });
}

function binaryPathIn(runtimeHome: string): string {
  const exe = process.platform === "win32" ? "t3.exe" : "t3";
  return join(runtimeHome, "runtime", "versions", T3_SERVER_VERSION, exe);
}

function isBinaryInstalled(runtimeHome: string): boolean {
  const dir = join(runtimeHome, "runtime", "versions", T3_SERVER_VERSION);
  try {
    return (
      existsSync(binaryPathIn(runtimeHome)) &&
      readFileSync(join(dir, ".install-complete"), "utf8").trim() === T3_SERVER_VERSION
    );
  } catch {
    return false;
  }
}

async function ensureT3Binary(launcherPath: string, runtimeHome: string, env: NodeJS.ProcessEnv): Promise<string> {
  const bin = binaryPathIn(runtimeHome);
  if (isBinaryInstalled(runtimeHome)) return bin;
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

async function waitForReady(httpBaseUrl: string, child: ChildProcess): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  const url = `${httpBaseUrl}${READY_PATH}`;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Local T3 server exited early with code ${String(child.exitCode)}.`);
    }
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1_000) });
      if (response.ok) return;
    } catch {
      // Server still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, READY_INTERVAL_MS));
  }
  throw new Error(`Timed out waiting for local T3 server at ${url}.`);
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
  private child: ChildProcess | null = null;
  private bootstrap: DesktopEnvironmentBootstrap | null = null;
  private bootstrapToken: string | null = null;
  private bearerToken: string | null = null;
  private starting: Promise<void> | null = null;
  private stopping = false;

  constructor(options: LocalT3ServerOptions) {
    this.options = options;
  }

  getBootstraps(): readonly DesktopEnvironmentBootstrap[] {
    return this.bootstrap ? [this.bootstrap] : [];
  }

  start(): Promise<void> {
    if (this.bootstrap && this.child?.exitCode === null) return Promise.resolve();
    return (this.starting ??= this.launch().finally(() => {
      this.starting = null;
    }));
  }

  async getBearerToken(): Promise<string> {
    if (this.bearerToken) return this.bearerToken;
    await this.start();
    if (!this.bootstrap?.httpBaseUrl || !this.bootstrapToken) {
      throw new Error("Local T3 server is not running.");
    }
    const token = await exchangeBearerToken(this.bootstrap.httpBaseUrl, this.bootstrapToken);
    this.bearerToken = token;
    return token;
  }

  async stop(): Promise<void> {
    this.stopping = true;
    const child = this.child;
    this.child = null;
    this.bootstrap = null;
    this.bootstrapToken = null;
    this.bearerToken = null;
    if (child?.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // Already exited.
        }
        resolve();
      }, STOP_GRACE_MS);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
      try {
        child.kill("SIGTERM");
      } catch {
        clearTimeout(timer);
        resolve();
      }
    });
  }

  private async launch(): Promise<void> {
    this.stopping = false;
    const env = buildChildEnv();
    const runtimeHome = this.options.runtimeHome ?? join(homedir(), ".t3");
    const binary = await ensureT3Binary(this.options.t3LauncherPath, runtimeHome, env);
    mkdirSync(this.options.t3Home, { recursive: true });
    const port = await reserveLoopbackPort();
    const token = randomBytes(32).toString("hex");
    const envelope: DesktopBackendBootstrap = {
      mode: "desktop",
      noBrowser: true,
      port,
      t3Home: this.options.t3Home,
      host: "127.0.0.1",
      desktopBootstrapToken: token,
      tailscaleServeEnabled: false,
      tailscaleServePort: 443,
    };
    const child = spawn(binary, ["--bootstrap-fd", "3"], {
      stdio: ["ignore", "pipe", "pipe", "pipe"],
      env: { ...env, T3CODE_HOME: this.options.t3Home },
    });
    const fd3 = child.stdio[3] as Writable | null;
    if (!fd3) {
      child.kill("SIGKILL");
      throw new Error("Failed to open bootstrap fd 3 for local T3 server.");
    }
    fd3.end(`${JSON.stringify(envelope)}\n`);
    this.attachLogs(child);
    this.child = child;

    const httpBaseUrl = `http://127.0.0.1:${String(port)}`;
    await waitForReady(httpBaseUrl, child);
    this.bootstrapToken = token;
    this.bearerToken = null;
    this.bootstrap = {
      id: PRIMARY_LOCAL_ENVIRONMENT_ID,
      label: "Local",
      httpBaseUrl,
      wsBaseUrl: `ws://127.0.0.1:${String(port)}`,
    };
    this.options.log?.(`[agents] local T3 server ready on ${httpBaseUrl}`);
  }

  private attachLogs(child: ChildProcess): void {
    const log = this.options.log;
    child.stderr?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8").trim();
      if (text) log?.(`[agents:t3] ${text}`);
    });
    child.once("exit", (code, signal) => {
      if (this.child === child) {
        this.child = null;
        this.bootstrap = null;
        this.bearerToken = null;
      }
      if (!this.stopping) {
        log?.(`[agents] local T3 server exited (code=${String(code)}, signal=${String(signal)})`);
      }
    });
  }
}
