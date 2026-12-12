// Diagnostics: everything that goes wrong lands in ~/Library/Logs/Context/errors.jsonl (capped
// at ~1MB with one rotated copy) and serious crashes also write self-contained JSON bundles under
// ~/Library/Logs/Context/crashes/. Crashpad captures native minidumps with build metadata, an
// active-session sentinel catches silent/unclean kills, and a rolling breadcrumb ring records the
// last 40 lifecycle events leading up to any fault.
import { notAFault } from "$shared/notfaults";
import { BreadcrumbRing, type BuildMeta, type CrashKind, type SessionRecord } from "$shared/crashes";
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { app, crashReporter, type WebContents } from "electron";
import { previousCrashes, readUncleanPreviousSession, writeCrashBundle, writeSessionRecord } from "./crash-report.js";

type Source = "main" | "renderer" | "native" | "crash";
export interface Problem {
  source: Source;
  level: "error" | "warn";
  message: string;
  stack?: string;
  where?: string;
}

const MAX_BYTES = 1_000_000;
const MAX_RECENT_PROBLEMS = 200;
/** Chromium console levels: 0 verbose, 1 info, 2 warning, 3 error. */
const WARNING = 2;
const ERROR = 3;
const RELOAD_AFTER_MS = 500;
const BREADCRUMB_FLUSH_MS = 2000;

export interface RecordedProblem extends Problem {
  readonly at: number;
}

export interface WatchedShell {
  readonly wc: WebContents;
  readonly label: string;
}

let logDir = "";
let file = "";
let runningBuild: BuildMeta | undefined;
let sessionStartedAt = "";
let sessionClean = false;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
const breadcrumbs = new BreadcrumbRing();
const watchedContents = new WeakSet<WebContents>();
const activeShells = new Map<number, WatchedShell>();
const recentProblems: RecordedProblem[] = [];
const problemListeners = new Set<(p: RecordedProblem) => void>();
const shellListeners = new Set<(shell: WatchedShell) => void>();

/** Subscribe to live diagnostic problems reported in main or watched renderers. */
export function subscribeDiagProblems(fn: (p: RecordedProblem) => void): () => void {
  problemListeners.add(fn);
  return () => {
    problemListeners.delete(fn);
  };
}

/** Subscribe to watched Context app shells (immediately replays currently active shells). */
export function subscribeWatchedShells(fn: (shell: WatchedShell) => void): () => void {
  shellListeners.add(fn);
  for (const shell of activeShells.values()) {
    if (!shell.wc.isDestroyed()) fn(shell);
  }
  return () => {
    shellListeners.delete(fn);
  };
}

/** Snapshot of main-process build info, lifecycle breadcrumbs, and recent problems. */
export function getDiagSnapshot(): {
  readonly build?: BuildMeta;
  readonly breadcrumbs: ReturnType<BreadcrumbRing["snapshot"]>;
  readonly recentProblems: readonly RecordedProblem[];
} {
  return {
    ...(runningBuild ? { build: runningBuild } : {}),
    breadcrumbs: breadcrumbs.snapshot(),
    recentProblems: [...recentProblems],
  };
}

function processMeta() {
  return {
    ...(process.versions.electron ? { electron: process.versions.electron } : {}),
    ...(process.versions.node ? { node: process.versions.node } : {}),
    platform: process.platform,
    arch: process.arch,
    pid: process.pid,
  };
}

function flushSession(clean = sessionClean): void {
  if (!logDir || !sessionStartedAt) return;
  const rec: SessionRecord = {
    pid: process.pid,
    startedAt: sessionStartedAt,
    clean,
    ...(clean ? { endedAt: new Date().toISOString() } : {}),
    ...(runningBuild ? { build: runningBuild } : {}),
    breadcrumbs: breadcrumbs.snapshot(),
  };
  writeSessionRecord(logDir, rec);
}

function scheduleSessionFlush(): void {
  if (flushTimer || sessionClean) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flushSession(false);
  }, BREADCRUMB_FLUSH_MS);
  flushTimer.unref();
}

/** Record a lightweight lifecycle breadcrumb (last 40 kept and attached to crash bundles). */
export function recordBreadcrumb(cat: string, msg: string): void {
  breadcrumbs.push(cat, msg);
  scheduleSessionFlush();
}

function persistCrash(kind: CrashKind, details: { message: string; stack?: string; where?: string }): void {
  if (!logDir) return;
  writeCrashBundle(logDir, {
    at: new Date().toISOString(),
    kind,
    message: details.message,
    ...(details.stack ? { stack: details.stack } : {}),
    ...(details.where ? { where: details.where } : {}),
    ...(runningBuild ? { build: runningBuild } : {}),
    process: processMeta(),
    breadcrumbs: breadcrumbs.snapshot(),
  });
}

export function report(p: Problem): void {
  const recorded: RecordedProblem = { ...p, at: Date.now() };
  recentProblems.push(recorded);
  if (recentProblems.length > MAX_RECENT_PROBLEMS) recentProblems.shift();
  for (const fn of problemListeners) {
    try {
      fn(recorded);
    } catch {
      /* listeners must never break diagnostics */
    }
  }
  try {
    if (!file) return;
    if (existsSync(file) && statSync(file).size > MAX_BYTES) renameSync(file, file.replace(/\.jsonl$/, ".1.jsonl"));
    appendFileSync(file, JSON.stringify({ at: new Date(recorded.at).toISOString(), ...p }) + "\n", "utf8");
  } catch {
    /* diagnostics must never take the app down */
  }
  const line = `[${p.source} ${p.level}] ${p.message}${p.where ? ` (${p.where})` : ""}`;
  if (p.level === "error") console.error(line);
  else console.warn(line);
}

const errText = (e: unknown) =>
  e instanceof Error ? { message: e.message, ...(e.stack ? { stack: e.stack } : {}) } : { message: String(e) };

function buildCrashpadExtra(build?: BuildMeta): Record<string, string> {
  return {
    app: "Context",
    ...(build?.commit ? { commit: build.commit } : {}),
    ...(build?.branch ? { branch: build.branch } : {}),
    ...(build?.dirty ? { dirty: "true" } : {}),
  };
}

function reportUncleanPreviousSession(dir: string, plannedRestart: boolean): void {
  const prev = readUncleanPreviousSession(dir, plannedRestart);
  if (!prev) return;
  const tag = prev.build?.commit ? ` @ ${prev.build.commit.slice(0, 8)}` : "";
  const message = `previous run ended unexpectedly (pid ${String(prev.pid)}, started ${prev.startedAt}${tag})`;
  const tail = prev.breadcrumbs
    .slice(-8)
    .map((b) => `${b.at} [${b.cat}] ${b.msg}`)
    .join("\n");
  report({ source: "crash", level: "error", message, ...(tail ? { stack: tail } : {}) });
  writeCrashBundle(dir, {
    at: new Date().toISOString(),
    kind: "unclean-exit",
    message,
    ...(tail ? { stack: tail } : {}),
    ...(prev.build ? { build: prev.build } : {}),
    breadcrumbs: prev.breadcrumbs,
  });
}

function reportNativeCrashes(dir: string): void {
  let crashDumpsDir: string | undefined;
  try {
    crashDumpsDir = app.getPath("crashDumps");
  } catch {
    crashDumpsDir = undefined;
  }
  for (const crash of previousCrashes(dir, crashDumpsDir ? { crashDumpsDir } : undefined)) {
    report({ source: "crash", level: "error", message: crash.message, stack: crash.stack, where: crash.where });
    persistCrash(crash.kind, crash);
  }
}

function wireProcessCrashListeners(): void {
  process.on("uncaughtException", (e) => {
    const info = errText(e);
    report({ source: "main", level: "error", ...info });
    persistCrash("uncaught-exception", info);
  });
  process.on("unhandledRejection", (e) => {
    const info = errText(e);
    report({ source: "main", level: "error", ...info });
    persistCrash("unhandled-rejection", info);
  });
  app.on("child-process-gone", (_e, d) => {
    if (d.reason === "clean-exit") return;
    const target = [d.type, d.serviceName ?? d.name].filter(Boolean).join("/");
    const message = `${target} process gone: ${d.reason} (exit ${String(d.exitCode)})`;
    report({ source: "crash", level: "error", message });
    persistCrash("child-gone", { message });
  });
  app.on("render-process-gone", (_e, wc, d) => {
    if (watchedContents.has(wc) || d.reason === "clean-exit") return;
    const url = wc.isDestroyed() ? "" : wc.getURL();
    const message = `webContents renderer gone: ${d.reason} (exit ${String(d.exitCode)})`;
    report({ source: "crash", level: "error", message, ...(url ? { where: url } : {}) });
    persistCrash("renderer-gone", { message, ...(url ? { where: url } : {}) });
  });
}

/** Call once on startup, before anything else can fail. */
export function initDiagnostics(opts?: { readonly build?: BuildMeta; readonly plannedRestart?: boolean }): void {
  logDir = app.getPath("logs");
  mkdirSync(logDir, { recursive: true });
  file = join(logDir, "errors.jsonl");
  runningBuild = opts?.build;
  sessionStartedAt = new Date().toISOString();
  sessionClean = false;

  // Native crashes: keep a local Crashpad minidump tagged with build commit/branch (no upload).
  crashReporter.start({ uploadToServer: false, extra: buildCrashpadExtra(runningBuild) });
  reportUncleanPreviousSession(logDir, opts?.plannedRestart === true);
  reportNativeCrashes(logDir);
  breadcrumbs.push(
    "lifecycle",
    `start (${runningBuild?.branch ?? "unknown"}@${runningBuild?.commit?.slice(0, 8) ?? "?"})`,
  );
  flushSession(false);
  wireProcessCrashListeners();
}

/** Mark the active session cleanly ended (called during prepareShutdown). */
export function markCleanShutdown(): void {
  if (sessionClean) return;
  sessionClean = true;
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  breadcrumbs.push("lifecycle", "clean-shutdown");
  flushSession(true);
}

/** Renderer problems for an app surface: console warnings/errors, load/preload failures, and crashes (auto-reloaded). */
export function watchRenderer(wc: WebContents, label = "renderer", onGone?: () => void): void {
  if (watchedContents.has(wc)) return;
  watchedContents.add(wc);
  const shell: WatchedShell = { wc, label };
  const wcId = wc.id;
  activeShells.set(wcId, shell);
  wc.once("destroyed", () => {
    activeShells.delete(wcId);
  });
  for (const fn of shellListeners) {
    try {
      fn(shell);
    } catch {
      /* listeners must never break window setup */
    }
  }
  wc.on("console-message", (ev) => {
    const level = ev.level === "error" ? ERROR : ev.level === "warning" ? WARNING : 0;
    if (level < WARNING) return;
    if (ev.message.startsWith("Uncaught")) return; // already reported, with its stack, by the page
    if (notAFault(ev.message)) return;
    const source = ev.sourceId.split("/").pop() ?? "";
    report({
      source: "renderer",
      level: level >= ERROR ? "error" : "warn",
      message: ev.message,
      where: `${label}:${source}:${String(ev.lineNumber)}`,
    });
  });
  wc.on("render-process-gone", (_e, d) => {
    const message = `${label} renderer gone: ${d.reason} (exit ${String(d.exitCode)})${d.reason === "clean-exit" ? "" : ", reloading"}`;
    report({ source: d.reason === "clean-exit" ? "renderer" : "crash", level: "error", message });
    if (d.reason === "clean-exit") return;
    persistCrash("renderer-gone", { message, where: label });
    onGone?.();
    setTimeout(() => {
      if (!wc.isDestroyed()) wc.reload();
    }, RELOAD_AFTER_MS);
  });
  wc.on("did-fail-load", (_e, code, desc, url) => {
    report({ source: "renderer", level: "error", message: `${label} load failed ${String(code)} ${desc}`, where: url });
  });
  wc.on("preload-error", (_e, path, e) => {
    report({ source: "renderer", level: "error", ...errText(e), where: `${label}:${path}` });
  });
}
