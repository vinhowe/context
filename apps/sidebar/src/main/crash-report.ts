// Local crash artifact persistence (Node/FS only, zero Electron imports):
// - Scans macOS .ips crash reports (Context*.ips and Electron*.ips) and Crashpad .dmp minidumps.
// - Persists active-session sentinel (session.json) to detect silent/unclean kills on next start.
// - Writes self-contained JSON crash bundles under <logs>/crashes/ (capped to newest 30 files).
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  matchesAppIps,
  parseIpsReport,
  parseSessionRecord,
  type CrashBundle,
  type CrashSummary,
  type SessionRecord,
} from "$shared/crashes";
import { writeAtomic } from "./files.js";

const DEFAULT_REPORTS_DIR = join(homedir(), "Library/Logs/DiagnosticReports");
const MAX_BUNDLES = 30;

function previousStart(marker: string): number {
  let since = 0;
  try {
    since = Number(readFileSync(marker, "utf8")) || 0;
  } catch {
    /* first run */
  }
  try {
    writeAtomic(marker, String(Date.now()));
  } catch {
    /* ignore */
  }
  return since;
}

function filesMatching(dir: string, since: number, match: (name: string) => boolean): string[] {
  try {
    return readdirSync(dir)
      .filter(match)
      .map((n) => join(dir, n))
      .filter((p) => {
        try {
          return statSync(p).mtimeMs >= since;
        } catch {
          return false;
        }
      });
  } catch {
    return [];
  }
}

function minidumpsSince(crashDumpsDir: string, since: number): CrashSummary[] {
  const dirs = [join(crashDumpsDir, "completed"), crashDumpsDir];
  const seen = new Set<string>();
  const out: CrashSummary[] = [];
  for (const d of dirs) {
    for (const p of filesMatching(d, since, (n) => n.endsWith(".dmp"))) {
      if (seen.has(p)) continue;
      seen.add(p);
      out.push({
        kind: "minidump",
        message: "Crashpad minidump captured from previous run",
        stack: "",
        where: p,
      });
    }
  }
  return out;
}

/** Native crashes (.ips reports and Crashpad .dmp minidumps) since the previous run started. */
export function previousCrashes(
  dir: string,
  opts?: { readonly reportsDir?: string; readonly crashDumpsDir?: string },
): CrashSummary[] {
  const since = previousStart(join(dir, "last-start"));
  if (!since) return [];
  const reportsDir = opts?.reportsDir ?? DEFAULT_REPORTS_DIR;
  const ips = filesMatching(reportsDir, since, matchesAppIps).flatMap((p) => {
    try {
      const parsed = parseIpsReport(p, readFileSync(p, "utf8"));
      return parsed ? [parsed] : [];
    } catch {
      return [];
    }
  });
  const dumps = opts?.crashDumpsDir ? minidumpsSince(opts.crashDumpsDir, since) : [];
  return [...ips, ...dumps];
}

/** Return the previous session record if it ended uncleanly (not a planned restart). */
export function readUncleanPreviousSession(dir: string, plannedRestart: boolean): SessionRecord | null {
  if (plannedRestart) return null;
  const path = join(dir, "session.json");
  if (!existsSync(path)) return null;
  try {
    const rec = parseSessionRecord(JSON.parse(readFileSync(path, "utf8")) as unknown);
    return rec && !rec.clean ? rec : null;
  } catch {
    return null;
  }
}

/** Persist the active or cleanly-ended session sentinel atomically. */
export function writeSessionRecord(dir: string, rec: SessionRecord): void {
  try {
    mkdirSync(dir, { recursive: true });
    writeAtomic(join(dir, "session.json"), `${JSON.stringify(rec, null, 2)}\n`);
  } catch {
    /* diagnostics must never take the app down */
  }
}

function safeTimestamp(iso: string): string {
  return iso.replace(/[:.]/g, "-");
}

function pruneOldBundles(crashesDir: string): void {
  try {
    const files = readdirSync(crashesDir)
      .filter((n) => n.endsWith(".json"))
      .sort();
    for (const stale of files.slice(0, Math.max(0, files.length - MAX_BUNDLES))) {
      rmSync(join(crashesDir, stale), { force: true });
    }
  } catch {
    /* ignore */
  }
}

/** Write a self-contained JSON crash bundle under `<dir>/crashes/`, keeping the newest 30. */
export function writeCrashBundle(dir: string, bundle: CrashBundle): string | null {
  try {
    const crashesDir = join(dir, "crashes");
    mkdirSync(crashesDir, { recursive: true });
    const name = `${safeTimestamp(bundle.at)}-${bundle.kind}.json`;
    const target = join(crashesDir, name);
    writeAtomic(target, `${JSON.stringify(bundle, null, 2)}\n`);
    pruneOldBundles(crashesDir);
    return target;
  } catch {
    return null;
  }
}
