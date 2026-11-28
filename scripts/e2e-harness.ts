import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createPrivateKey, createPublicKey, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export interface GeneratedSecrets {
  originSecret: string;
  shareSeedB64: string;
  sharePubKeyB64: string;
}

export interface IsolatedStack {
  repoRoot: string;
  dataDir: string;
  ownerPort: number;
  guestPort: number;
  webPort: number;
  ownerUrl: string;
  guestUrl: string;
  webUrl: string;
  secrets: GeneratedSecrets;
  restartServer: () => Promise<void>;
  runCargoTest: (pkg: string, filter: string) => Promise<void>;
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

export function generateSecrets(): GeneratedSecrets {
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

async function killChild(proc: ChildProcess | null): Promise<void> {
  if (!proc?.pid) return;
  try {
    process.kill(-proc.pid, "SIGTERM");
  } catch {
    proc.kill("SIGTERM");
  }
  await delay(150);
  if (proc.exitCode === null) {
    try {
      process.kill(-proc.pid, "SIGKILL");
    } catch {
      proc.kill("SIGKILL");
    }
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
  const proc = spawn(opts.serverBin, [], {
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
  return proc;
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
    ],
    {
      cwd: repoRoot,
      detached: true,
      stdio: "ignore",
      env: { ...process.env, CANVAS_SERVER_URL: ownerUrl },
    },
  );
}

export async function startIsolatedStack(repoRoot: string, keepArtifacts = false): Promise<IsolatedStack> {
  const serverBin = assertPrebuiltArtifacts(repoRoot);
  const [ownerPort, guestPort, webPort] = await Promise.all([freePort(), freePort(), freePort()]);
  const ownerUrl = `http://127.0.0.1:${ownerPort}`;
  const guestUrl = `http://127.0.0.1:${guestPort}`;
  const webUrl = `http://127.0.0.1:${webPort}`;
  const dataDir = mkdtempSync(join(tmpdir(), "canvas-e2e-data-"));
  mkdirSync(dataDir, { recursive: true });
  const secrets = generateSecrets();

  let serverProc = spawnCanvasServer({ serverBin, repoRoot, dataDir, ownerPort, guestPort, webUrl, secrets });
  let viteProc: ChildProcess | null = null;
  const cargoCache = new Map<string, Promise<void>>();

  try {
    await waitForHealth(`${ownerUrl}/health`);
    viteProc = spawnViteDev(repoRoot, webPort, ownerUrl);
    await waitForHttp(webUrl);
  } catch (err) {
    await killChild(viteProc);
    await killChild(serverProc);
    if (!keepArtifacts) rmSync(dataDir, { recursive: true, force: true });
    throw err;
  }

  return {
    repoRoot,
    dataDir,
    ownerPort,
    guestPort,
    webPort,
    ownerUrl,
    guestUrl,
    webUrl,
    secrets,
    restartServer: async () => {
      await killChild(serverProc);
      serverProc = spawnCanvasServer({ serverBin, repoRoot, dataDir, ownerPort, guestPort, webUrl, secrets });
      await waitForHealth(`${ownerUrl}/health`);
    },
    runCargoTest: (pkg: string, filter: string) => {
      const key = `${pkg}::${filter}`;
      const existing = cargoCache.get(key);
      if (existing) return existing;
      const promise = execCargoTest(repoRoot, pkg, filter);
      cargoCache.set(key, promise);
      return promise;
    },
    stop: async () => {
      await killChild(viteProc);
      await killChild(serverProc);
      if (!keepArtifacts) rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

function parsePassedCount(stdout: string): number {
  const matches = [...stdout.matchAll(/test result: ok\.\s+(\d+)\s+passed;\s+0\s+failed;/g)];
  return matches.reduce((sum, m) => sum + Number(m[1] ?? 0), 0);
}

function execCargoTest(repoRoot: string, pkg: string, filter: string): Promise<void> {
  if (filter.trim().length === 0) {
    return Promise.reject(new Error(`execCargoTest(${pkg}) requires a non-empty filter`));
  }
  return new Promise((resolve, reject) => {
    const args = ["test", "-p", pkg, filter];
    const env = { ...process.env, CARGO_BUILD_JOBS: "2" };
    execFile("cargo", args, { cwd: repoRoot, env, maxBuffer: 16 << 20 }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(`cargo ${args.join(" ")} failed:\n${stdout}\n${stderr}`));
        return;
      }
      if (parsePassedCount(stdout) === 0) {
        reject(new Error(`cargo ${args.join(" ")} matched 0 tests (silent 0-match pass prevented):\n${stdout}`));
        return;
      }
      resolve();
    });
  });
}
