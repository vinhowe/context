// Staged desktop updates: `scripts/redeploy-sidebar.sh` builds into `out.next` and writes
// `out.next/update.json` as the single source of truth. We poll that marker, notify all open
// windows, and on click exit non-zero (75) so launchd (`KeepAlive: { SuccessfulExit: false }`)
// immediately relaunches `run-sidebar.sh`, which swaps `out.next` into `out`.
import { app, BrowserWindow, ipcMain } from "electron";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { currentGitCommit } from "@context/issues";
import type { BuildInfo, PendingUpdate } from "$shared/ipc";
import { markRestarting } from "./restart.js";

declare const __BUILD_COMMIT__: string | undefined;

const POLL_MS = 2500;
const REPORT_RETRY_MS = 60_000;
const RESTART_EXIT_CODE = 75;
const CLEANUP_TIMEOUT_MS = 1200;

export interface UpdateIpcOptions {
  mainDir: string;
  hub: string | null;
  device: string;
  beforeRestart: () => Promise<void>;
}

function parsePendingUpdate(raw: unknown): PendingUpdate | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.sha !== "string" || typeof r.subject !== "string" || typeof r.builtAt !== "string") return null;
  const commit = typeof r.commit === "string" && r.commit.length > 0 ? r.commit : undefined;
  return { sha: r.sha, ...(commit ? { commit } : {}), subject: r.subject, builtAt: r.builtAt };
}

function readPending(markerPath: string): PendingUpdate | null {
  try {
    return parsePendingUpdate(JSON.parse(readFileSync(markerPath, "utf8")) as unknown);
  } catch {
    return null;
  }
}

function commitOf(update: PendingUpdate | null): string | null {
  if (!update) return null;
  const candidate = update.commit ?? update.sha;
  return candidate && candidate !== "unknown" ? candidate : null;
}

function buildTimeCommit(): string | null {
  return typeof __BUILD_COMMIT__ === "string" && __BUILD_COMMIT__.length > 0 ? __BUILD_COMMIT__ : null;
}

/** Running build commit SHA: `out/update.json` (deployed), else Vite `__BUILD_COMMIT__`, else git HEAD. */
export function readRunningCommit(mainDir: string): string | null {
  const runningMarker = readPending(join(resolve(mainDir, ".."), "update.json"));
  return commitOf(runningMarker) ?? buildTimeCommit() ?? currentGitCommit(mainDir) ?? null;
}

function sameUpdate(a: PendingUpdate | null, b: PendingUpdate | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.sha === b.sha && a.commit === b.commit && a.builtAt === b.builtAt;
}

function broadcast(pending: PendingUpdate | null): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send("update:changed", pending);
  }
}

async function postDeployment(
  hub: string,
  payload: { app: string; device: string; runningSha: string; stagedSha: string | null },
): Promise<boolean> {
  try {
    const res = await fetch(`${hub}/issues/deployments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export function registerUpdateIpc(opts: UpdateIpcOptions): void {
  const markerPath = join(resolve(opts.mainDir, "../.."), "out.next", "update.json");
  const runningSha = readRunningCommit(opts.mainDir);
  let current = readPending(markerPath);
  let restartingNow = false;
  let lastReportedKey: string | null = null;

  const buildInfoOf = (pending: PendingUpdate | null): BuildInfo => ({
    runningSha,
    stagedSha: commitOf(pending),
    ...(pending ? { subject: pending.subject, builtAt: pending.builtAt } : {}),
  });

  const reportBuild = (pending: PendingUpdate | null, force = false): void => {
    if (!opts.hub || !runningSha) return;
    const stagedSha = commitOf(pending);
    const key = `${runningSha}:${stagedSha ?? ""}`;
    if (!force && lastReportedKey === key) return;
    void postDeployment(opts.hub, { app: "sidebar", device: opts.device, runningSha, stagedSha }).then((ok) => {
      if (ok) lastReportedKey = key;
    });
  };

  const refresh = (): PendingUpdate | null => {
    const next = readPending(markerPath);
    if (!sameUpdate(current, next)) {
      current = next;
      broadcast(current);
      reportBuild(current, true);
    }
    return current;
  };

  reportBuild(current, true);
  const timer = setInterval(refresh, POLL_MS);
  timer.unref();
  const retryTimer = setInterval(() => reportBuild(current, false), REPORT_RETRY_MS);
  retryTimer.unref();

  ipcMain.handle("update:pending", () => refresh());
  ipcMain.handle("update:build-info", () => buildInfoOf(refresh()));
  ipcMain.on("update:restart", () => {
    if (restartingNow) return;
    restartingNow = true;
    markRestarting();
    const timeout = new Promise<void>((resolveTimeout) => setTimeout(resolveTimeout, CLEANUP_TIMEOUT_MS));
    void Promise.race([opts.beforeRestart().catch(() => undefined), timeout]).finally(() => {
      app.exit(RESTART_EXIT_CODE);
    });
  });
}
