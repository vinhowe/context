import { spawn, type ChildProcess } from "node:child_process";
import { createPrivateKey, createPublicKey, randomBytes } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { mkDiskTempDir } from "../disk-tmp.ts";

interface GeneratedSecrets {
  originSecret: string;
  shareSeedB64: string;
  sharePubKeyB64: string;
}

export interface IsolatedStack {
  ownerUrl: string;
  webUrl: string;
  stop: () => Promise<void>;
}

const PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => {
        if (port > 0) resolve(port);
        else reject(new Error("Failed to allocate ephemeral loopback port"));
      });
    });
  });
}

function generateSecrets(): GeneratedSecrets {
  const originSecret = randomBytes(32).toString("base64url");
  const seed = randomBytes(32);
  const shareSeedB64 = seed.toString("base64url");
  const priv = createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, seed]), format: "der", type: "pkcs8" });
  const spki = createPublicKey(priv).export({ format: "der", type: "spki" });
  const sharePubKeyB64 = spki.subarray(spki.length - 32).toString("base64url");
  return { originSecret, shareSeedB64, sharePubKeyB64 };
}

async function waitForHealth(url: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // Server still booting.
    }
    await delay(120);
  }
  throw new Error(`Timed out waiting for readiness at ${url}`);
}

async function waitForHttp(url: string, timeoutMs = 25_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const [rootRes, viteRes] = await Promise.all([fetch(url), fetch(`${url}/@vite/client`)]);
      if (rootRes.ok && viteRes.ok) {
        await rootRes.text();
        await viteRes.text();
        await delay(300);
        return;
      }
    } catch {
      // Vite still booting.
    }
    await delay(150);
  }
  throw new Error(`Timed out waiting for web server at ${url}`);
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
  if (proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve();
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

export async function stopChildProcess(proc: ChildProcess | null, graceMs = 400): Promise<void> {
  if (!proc?.pid) return;
  for (const sig of ["SIGTERM", "SIGKILL"] as const) {
    if (proc.exitCode !== null || proc.signalCode !== null) break;
    signalGroup(proc, sig);
    await waitForExit(proc, graceMs);
  }
}

function spawnCanvasServer(opts: {
  serverBin: string;
  repoRoot: string;
  dataDir: string;
  ownerPort: number;
  guestPort: number;
  webUrl: string;
  secrets: GeneratedSecrets;
}): ChildProcess {
  return spawn(opts.serverBin, [], {
    cwd: opts.repoRoot,
    detached: true,
    stdio: "ignore",
    env: {
      ...process.env,
      CANVAS_ENV: "dev",
      CANVAS_PORT: String(opts.ownerPort),
      CANVAS_GUEST_PORT: String(opts.guestPort),
      CANVAS_DATA_DIR: opts.dataDir,
      CANVAS_ORIGIN_SECRET: opts.secrets.originSecret,
      CANVAS_SHARE_SIGNING_KEY: opts.secrets.shareSeedB64,
      CANVAS_SHARE_ORIGIN: opts.webUrl,
    },
  });
}

function assertPrebuiltArtifacts(repoRoot: string): string {
  const serverBin = join(repoRoot, "target/debug/canvas-server");
  const wasmJs = join(repoRoot, "crates/canvas-wasm/pkg/canvas_wasm.js");
  if (!existsSync(serverBin)) {
    throw new Error(`Missing ${serverBin}; run "cargo build -p canvas-server" first`);
  }
  if (!existsSync(wasmJs)) {
    throw new Error(`Missing ${wasmJs}; run wasm-bindgen build for canvas-wasm first`);
  }
  return serverBin;
}

function spawnViteDev(repoRoot: string, webPort: number, ownerUrl: string): ChildProcess {
  return spawn(
    "pnpm",
    [
      "--filter",
      "@context/canvas-web",
      "exec",
      "vite",
      "dev",
      "--port",
      String(webPort),
      "--host",
      "127.0.0.1",
      "--strictPort",
      "--bypass-lock",
    ],
    {
      cwd: repoRoot,
      detached: true,
      stdio: "ignore",
      env: { ...process.env, CANVAS_SERVER_URL: ownerUrl },
    },
  );
}

export async function startIsolatedStack(repoRoot: string): Promise<IsolatedStack> {
  const serverBin = assertPrebuiltArtifacts(repoRoot);
  const [ownerPort, guestPort, webPort] = await Promise.all([freePort(), freePort(), freePort()]);
  const ownerUrl = `http://127.0.0.1:${ownerPort}`;
  const webUrl = `http://127.0.0.1:${webPort}`;
  const { dir: dataDir, cleanup: cleanupDataDir } = mkDiskTempDir("canvas-e2e-data-");
  mkdirSync(dataDir, { recursive: true });
  const secrets = generateSecrets();

  const serverProc = spawnCanvasServer({ serverBin, repoRoot, dataDir, ownerPort, guestPort, webUrl, secrets });
  let viteProc: ChildProcess | null = null;

  try {
    await waitForHealth(`${ownerUrl}/health`);
    viteProc = spawnViteDev(repoRoot, webPort, ownerUrl);
    await waitForHttp(webUrl);
  } catch (err) {
    await stopChildProcess(viteProc, 200);
    await stopChildProcess(serverProc, 200);
    cleanupDataDir();
    throw err;
  }

  return {
    ownerUrl,
    webUrl,
    stop: async () => {
      await stopChildProcess(viteProc, 200);
      await stopChildProcess(serverProc, 200);
      cleanupDataDir();
    },
  };
}

export async function mcpCall(serverUrl: string, name: string, args: Record<string, unknown>): Promise<unknown> {
  const res = await fetch(`${serverUrl}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const body = (await res.json()) as { result?: { isError?: boolean } };
  if (!res.ok || body.result?.isError) throw new Error(`MCP ${name} failed: ${JSON.stringify(body)}`);
  return body.result;
}

export async function seedBoardNodes(
  serverUrl: string,
  boardId: string,
  title: string,
  nodes: readonly Record<string, unknown>[],
): Promise<void> {
  const createRes = await fetch(`${serverUrl}/api/boards`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: boardId, title }),
  });
  if (!createRes.ok) throw new Error(`Failed creating board: ${createRes.status}`);
  for (const node of nodes) {
    await mcpCall(serverUrl, "canvas_dispatch_command", { board_id: boardId, command: { cmd: "create_node", node } });
  }
}
