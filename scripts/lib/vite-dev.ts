// Shared Vite dev-server spawn + HTTP readiness helpers for scripts/shot.ts and scripts/e2e/harness.ts.
import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

export interface WaitForHttpOptions {
  readonly timeoutMs?: number;
  readonly pollMs?: number;
  readonly child?: ChildProcess;
  readonly okOnly?: boolean;
  readonly viteClient?: boolean;
}

function assertRunning(child: ChildProcess | undefined): void {
  if (child && (child.exitCode !== null || child.signalCode !== null)) {
    throw new Error(`target server exited early (code ${String(child.exitCode)})`);
  }
}

async function probeOnce(url: string, okOnly: boolean, viteClient: boolean): Promise<boolean> {
  if (viteClient) {
    const [rootRes, viteRes] = await Promise.all([fetch(url), fetch(`${url}/@vite/client`)]);
    if (!rootRes.ok || !viteRes.ok) return false;
    await Promise.all([rootRes.text(), viteRes.text()]);
    await delay(300);
    return true;
  }
  const res = await fetch(url);
  await res.body?.cancel();
  return okOnly ? res.ok : res.ok || res.status < 500;
}

async function tryProbe(url: string, okOnly: boolean, viteClient: boolean): Promise<boolean> {
  try {
    return await probeOnce(url, okOnly, viteClient);
  } catch {
    return false;
  }
}

export async function waitForHttp(url: string, opts: WaitForHttpOptions = {}): Promise<void> {
  const timeoutMs = opts.timeoutMs ?? 20_000;
  const pollMs = opts.pollMs ?? 150;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    assertRunning(opts.child);
    if (await tryProbe(url, opts.okOnly ?? false, opts.viteClient ?? false)) return;
    await delay(pollMs);
  }
  throw new Error(`timed out waiting for ${url}`);
}

export interface SpawnViteDevOptions {
  readonly pkg: string;
  readonly cwd: string;
  readonly port: number;
  readonly extraArgs?: readonly string[];
  readonly env?: NodeJS.ProcessEnv;
}

export function spawnViteDev(opts: SpawnViteDevOptions): ChildProcess {
  const args = [
    "--filter",
    opts.pkg,
    "exec",
    "vite",
    "dev",
    "--port",
    String(opts.port),
    "--host",
    "127.0.0.1",
    "--strictPort",
    ...(opts.extraArgs ?? []),
  ];
  return spawn("pnpm", args, {
    cwd: opts.cwd,
    stdio: "ignore",
    detached: true,
    env: { ...process.env, ...opts.env },
  });
}
