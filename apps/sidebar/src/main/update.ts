// Staged desktop updates: `scripts/redeploy-sidebar.sh` builds into `out.next` and writes
// `out.next/update.json` as the single source of truth. We poll that marker, notify all open
// windows, and on click exit non-zero (75) so launchd (`KeepAlive: { SuccessfulExit: false }`)
// immediately relaunches `run-sidebar.sh`, which swaps `out.next` into `out`.
import { app, BrowserWindow, ipcMain } from "electron";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { PendingUpdate } from "$shared/ipc";
import { markRestarting } from "./restart.js";

const POLL_MS = 2500;
const RESTART_EXIT_CODE = 75;
const CLEANUP_TIMEOUT_MS = 1200;

function parsePendingUpdate(raw: unknown): PendingUpdate | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.sha !== "string" || typeof r.subject !== "string" || typeof r.builtAt !== "string") return null;
  return { sha: r.sha, subject: r.subject, builtAt: r.builtAt };
}

function readPending(markerPath: string): PendingUpdate | null {
  try {
    return parsePendingUpdate(JSON.parse(readFileSync(markerPath, "utf8")) as unknown);
  } catch {
    return null;
  }
}

function sameUpdate(a: PendingUpdate | null, b: PendingUpdate | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.sha === b.sha && a.builtAt === b.builtAt;
}

function broadcast(pending: PendingUpdate | null): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send("update:changed", pending);
  }
}

export function registerUpdateIpc(mainDir: string, beforeRestart: () => Promise<void>): void {
  const markerPath = join(resolve(mainDir, "../.."), "out.next", "update.json");
  let current = readPending(markerPath);
  let restartingNow = false;

  const refresh = (): PendingUpdate | null => {
    const next = readPending(markerPath);
    if (!sameUpdate(current, next)) {
      current = next;
      broadcast(current);
    }
    return current;
  };

  const timer = setInterval(refresh, POLL_MS);
  timer.unref();

  ipcMain.handle("update:pending", () => refresh());
  ipcMain.on("update:restart", () => {
    if (restartingNow) return;
    restartingNow = true;
    markRestarting();
    const timeout = new Promise<void>((resolveTimeout) => setTimeout(resolveTimeout, CLEANUP_TIMEOUT_MS));
    void Promise.race([beforeRestart().catch(() => undefined), timeout]).finally(() => {
      app.exit(RESTART_EXIT_CODE);
    });
  });
}
