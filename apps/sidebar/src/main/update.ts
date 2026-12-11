// Staged desktop updates: `scripts/redeploy-sidebar.sh` builds into `out.next` and writes
// `out.next/update.json` as the single source of truth. We poll that marker, notify all open
// windows, and on click exit non-zero (75) so launchd (`KeepAlive: { SuccessfulExit: false }`)
// immediately relaunches `run-sidebar.sh`, which swaps `out.next` into `out`.
import { app, ipcMain, webContents } from "electron";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { currentGitBranch, currentGitCommit } from "@context/issues";
import type { BuildInfo, PendingUpdate } from "$shared/ipc";
import { markRestarting } from "./restart.js";

declare const __BUILD_COMMIT__: string | undefined;
declare const __BUILD_BRANCH__: string | undefined;
declare const __BUILD_DIRTY__: boolean | undefined;

export interface RunningBuild {
  readonly commit: string | null;
  readonly branch: string | null;
  readonly dirty: boolean;
}

const POLL_MS = 2500;
const REPORT_RETRY_MS = 60_000;
const RESTART_EXIT_CODE = 75;
const CLEANUP_TIMEOUT_MS = 1200;
const LAUNCHD_AGENT_LABEL = "com.vinhowe.context";

export interface UpdateIpcOptions {
  mainDir: string;
  hub: string | null;
  device: string;
  beforeRestart: () => Promise<void>;
}

function nonEmptyText(v: unknown): string | undefined {
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined;
}

function parsePendingUpdate(raw: unknown): PendingUpdate | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.sha !== "string" || typeof r.subject !== "string" || typeof r.builtAt !== "string") return null;
  const commit = nonEmptyText(r.commit);
  const branch = nonEmptyText(r.branch);
  const dirty = r.dirty === true ? true : undefined;
  return {
    sha: r.sha,
    ...(commit ? { commit } : {}),
    ...(branch ? { branch } : {}),
    ...(dirty ? { dirty } : {}),
    subject: r.subject,
    builtAt: r.builtAt,
  };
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

function buildTimeBranch(): string | null {
  return typeof __BUILD_BRANCH__ === "string" && __BUILD_BRANCH__.length > 0 ? __BUILD_BRANCH__ : null;
}

function buildTimeDirty(): boolean {
  return typeof __BUILD_DIRTY__ === "boolean" && __BUILD_DIRTY__;
}

function firstText(...candidates: (string | null | undefined)[]): string | null {
  for (const c of candidates) {
    if (c && c.length > 0) return c;
  }
  return null;
}

/** Running build metadata: `out/update.json` (deployed), else Vite `__BUILD_*__`, else git HEAD. */
export function readRunningBuild(mainDir: string): RunningBuild {
  const runningMarker = readPending(join(resolve(mainDir, ".."), "update.json"));
  const commit = firstText(commitOf(runningMarker), buildTimeCommit(), currentGitCommit(mainDir));
  const branch = firstText(runningMarker?.branch, buildTimeBranch(), currentGitBranch(mainDir));
  const dirty = runningMarker ? runningMarker.dirty === true : buildTimeDirty();
  return { commit, branch, dirty };
}

function sameUpdate(a: PendingUpdate | null, b: PendingUpdate | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.sha === b.sha && a.commit === b.commit && a.branch === b.branch && a.dirty === b.dirty && a.builtAt === b.builtAt
  );
}

function broadcast(pending: PendingUpdate | null): void {
  for (const wc of webContents.getAllWebContents()) {
    if (!wc.isDestroyed()) wc.send("update:changed", pending);
  }
}

interface DeploymentReport {
  app: string;
  device: string;
  runningSha: string;
  runningBranch?: string;
  stagedSha: string | null;
  stagedBranch?: string | null;
}

async function postDeployment(hub: string, payload: DeploymentReport): Promise<boolean> {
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

function buildInfoFrom(running: RunningBuild, pending: PendingUpdate | null): BuildInfo {
  return {
    runningSha: running.commit,
    runningBranch: running.branch,
    runningDirty: running.dirty,
    stagedSha: commitOf(pending),
    stagedBranch: pending?.branch ?? null,
    ...(pending?.dirty ? { stagedDirty: true } : {}),
    ...(pending ? { subject: pending.subject, builtAt: pending.builtAt } : {}),
  };
}

function deploymentReportFor(
  device: string,
  running: RunningBuild,
  pending: PendingUpdate | null,
): { key: string; payload: DeploymentReport } | null {
  if (!running.commit) return null;
  const stagedSha = commitOf(pending);
  const stagedBranch = pending?.branch ?? null;
  const key = [running.commit, running.branch ?? "", stagedSha ?? "", stagedBranch ?? ""].join(":");
  const payload: DeploymentReport = {
    app: "sidebar",
    device,
    runningSha: running.commit,
    ...(running.branch ? { runningBranch: running.branch } : {}),
    stagedSha,
    stagedBranch,
  };
  return { key, payload };
}

export function registerUpdateIpc(opts: UpdateIpcOptions): void {
  const markerPath = join(resolve(opts.mainDir, "../.."), "out.next", "update.json");
  const running = readRunningBuild(opts.mainDir);
  let current = readPending(markerPath);
  let restartingNow = false;
  let lastReportedKey: string | null = null;

  const reportBuild = (pending: PendingUpdate | null, force = false): void => {
    if (!opts.hub) return;
    const report = deploymentReportFor(opts.device, running, pending);
    if (!report || (!force && lastReportedKey === report.key)) return;
    void postDeployment(opts.hub, report.payload).then((ok) => {
      if (ok) lastReportedKey = report.key;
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
  ipcMain.handle("update:build-info", () => buildInfoFrom(running, refresh()));
  ipcMain.on("update:restart", () => {
    if (restartingNow) return;
    restartingNow = true;
    markRestarting();
    const timeout = new Promise<void>((resolveTimeout) => setTimeout(resolveTimeout, CLEANUP_TIMEOUT_MS));
    void Promise.race([opts.beforeRestart().catch(() => undefined), timeout]).finally(() => {
      if (process.env.XPC_SERVICE_NAME === LAUNCHD_AGENT_LABEL) {
        app.exit(RESTART_EXIT_CODE);
      } else {
        // Launched via Context.app (Spotlight/Dock/default browser), not launchd KeepAlive.
        app.relaunch();
        app.exit(0);
      }
    });
  });
}
