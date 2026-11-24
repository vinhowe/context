// Which hub this Mac syncs with: prod, the real log, or dev, the sandbox on neutron
// (scripts/dev-hub.sh), where trying things out never touches the real one. Each has its own copy
// of the log here (dev's in userData/dev, with its own usage counts and window
// history): :dev and :prod start the sidebar again on the other, and nothing moves between them.
// A test's data dir (SIDEBAR_DATA) is a place of its own, synced only with SIDEBAR_HUB.
import { spawn } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { app, powerMonitor } from "electron";
import type { Server, StoreOptions } from "$shared/ipc";
import { report } from "./diag.js";
import { writeAtomic } from "./files.js";
import { markRestart } from "./restart.js";
import type { EventLog } from "./store.js";
import { SyncClient } from "./sync.js";

const HUBS: Record<Server, string> = { prod: "ws://neutron:9330/sync", dev: "ws://neutron:9331/sync" };

export interface Place {
  /** null: a test's data dir (SIDEBAR_DATA). */
  server: Server | null;
  /** The log and its assets, sync's state, and what's kept of the screen. */
  data: string;
  usage: string;
  /** "" for none. */
  hub: string;
}

const chosenFile = (): string => join(app.getPath("userData"), "server.json");

/** The hub chosen on this Mac (prod unless :dev said otherwise). */
export function chosen(): Server {
  try {
    const kept: unknown = JSON.parse(readFileSync(chosenFile(), "utf8"));
    return typeof kept === "object" && kept !== null && "server" in kept && kept.server === "dev" ? "dev" : "prod";
  } catch {
    return "prod"; // never chosen
  }
}

export function placeOf(server: Server, dirs: { userData: string; logs: string }, env = process.env): Place {
  const test = env.SIDEBAR_DATA;
  if (test) return { server: null, data: test, usage: join(test, "usage"), hub: env.SIDEBAR_HUB ?? "" };
  if (server === "prod")
    return { server, data: dirs.userData, usage: join(dirs.logs, "usage"), hub: env.SIDEBAR_HUB ?? HUBS.prod };
  const dev = join(dirs.userData, "dev");
  return { server, data: dev, usage: join(dev, "usage"), hub: HUBS.dev };
}

/** Where the renderer's store keeps the log, and the hub it syncs with (docs/livestore.md). */
export function storeOptions(device: string, place: Place): StoreOptions {
  return { device, store: place.server ?? "test", hub: place.hub || null, server: place.server, storage: "opfs" };
}

/** Starts the sidebar again on `server`. */
export function restartOn(server: Server): void {
  writeAtomic(chosenFile(), JSON.stringify({ server }));
  restart();
}

/** As deployed, launchd's job is asked to start again (so it stays launchd's); run by hand, it
 *  relaunches itself. */
function restart(): void {
  markRestart();
  const job = process.env.XPC_SERVICE_NAME;
  if (job?.startsWith("com.vinhowe.note-sidebar")) {
    spawn("launchctl", ["kickstart", "-k", `gui/${String(process.getuid?.())}/${job}`], {
      detached: true,
      stdio: "ignore",
    }).unref();
    return;
  }
  app.relaunch();
  app.exit(0);
}

/** The hub's log isn't the one this Mac's copy came from: it was started again. The dev hub is
 *  reset on purpose, so the dev copy goes and the sidebar starts again with the new one; prod's
 *  copy is never thrown away (sync stops, and says why). */
function hubStartedAgain(place: Place): void {
  if (place.server !== "dev") {
    report({ source: "main", level: "error", message: "sync: the hub's log isn't the one this Mac knew; stopped" });
    return;
  }
  for (const f of ["events.jsonl", "sync.json"]) rmSync(join(place.data, f), { force: true });
  restart();
}

/** Sync main's copy of the log with the place's hub, if it has one. (Main reads it, for the
 *  reminders and where a capture goes; the renderer's store writes: docs/livestore.md.) */
export function startSync(log: EventLog, place: Place): SyncClient | null {
  if (!place.hub) return null;
  const sync = new SyncClient({
    url: place.hub,
    log,
    server: place.server ?? undefined,
    onProblem: (message) => {
      report({ source: "main", level: "warn", message: `sync: ${message}` });
    },
    onStartedAgain: () => {
      hubStartedAgain(place);
    },
  });
  sync.start();
  powerMonitor.on("resume", () => {
    sync.kick();
  });
  powerMonitor.on("unlock-screen", () => {
    sync.kick();
  });
  return sync;
}
