// After a native crash, macOS leaves an .ips report in ~/Library/Logs/DiagnosticReports; on the
// next start, its gist (exception, the faulting thread's top frames) goes into the diagnostics log.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { writeAtomic } from "./files.js";

const REPORTS = join(homedir(), "Library/Logs/DiagnosticReports");
const FRAMES = 8;

interface Ips {
  exception?: { type?: string; signal?: string };
  faultingThread?: number;
  threads?: { frames?: { imageIndex?: number; symbol?: string; imageOffset?: number }[] }[];
  usedImages?: { name?: string }[];
}

export interface CrashSummary {
  message: string;
  stack: string;
  where: string;
}

/** When the previous run started (0 on the first run); records this run's start. */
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

function reportsSince(since: number): string[] {
  try {
    return readdirSync(REPORTS)
      .filter((n) => /^Electron.*\.ips$/.test(n))
      .map((n) => join(REPORTS, n))
      .filter((p) => statSync(p).mtimeMs >= since);
  } catch {
    return [];
  }
}

function summarize(path: string): CrashSummary | null {
  try {
    const text = readFileSync(path, "utf8");
    const ips = JSON.parse(text.slice(text.indexOf("\n") + 1)) as Ips; // line 1 is a header
    const thread = ips.threads?.[ips.faultingThread ?? 0];
    const frame = (f: { imageIndex?: number; symbol?: string; imageOffset?: number }) =>
      `${ips.usedImages?.[f.imageIndex ?? -1]?.name ?? "?"} ${f.symbol ?? `+${String(f.imageOffset ?? "?")}`}`;
    return {
      message: `previous run crashed: ${ips.exception?.type ?? "?"} ${ips.exception?.signal ?? ""}`.trim(),
      stack: (thread?.frames ?? []).slice(0, FRAMES).map(frame).join("\n"),
      where: path,
    };
  } catch {
    return null; // unreadable report: skip
  }
}

/** Crashes since the previous run started, summarized. `dir` holds the start marker. */
export function previousCrashes(dir: string): CrashSummary[] {
  const since = previousStart(join(dir, "last-start"));
  if (!since) return [];
  return reportsSince(since).flatMap((p) => summarize(p) ?? []);
}
