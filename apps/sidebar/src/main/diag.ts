// Diagnostics: everything that goes wrong lands in one JSONL file, so it can be read without
// anyone having to notice and copy it. ~/Library/Logs/note-sidebar/errors.jsonl, one problem per
// line: { at, source, level, message, stack?, where? }. Capped at ~1MB (one rotated file kept).
import { notAFault } from "$shared/notfaults";
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { app, crashReporter, type WebContents } from "electron";
import { previousCrashes } from "./crash-report.js";

type Source = "main" | "renderer" | "native" | "crash";
export interface Problem {
  source: Source;
  level: "error" | "warn";
  message: string;
  stack?: string;
  where?: string;
}

const MAX_BYTES = 1_000_000;
/** Chromium console levels: 0 verbose, 1 info, 2 warning, 3 error. */
const WARNING = 2;
const ERROR = 3;
const RELOAD_AFTER_MS = 500;
let file = "";

export function report(p: Problem): void {
  try {
    if (!file) return;
    if (existsSync(file) && statSync(file).size > MAX_BYTES) renameSync(file, file.replace(/\.jsonl$/, ".1.jsonl"));
    appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...p }) + "\n", "utf8");
  } catch {
    /* diagnostics must never take the app down */
  }
  const line = `[${p.source} ${p.level}] ${p.message}${p.where ? ` (${p.where})` : ""}`;
  if (p.level === "error") console.error(line);
  else console.warn(line);
}

const errText = (e: unknown) =>
  e instanceof Error ? { message: e.message, ...(e.stack ? { stack: e.stack } : {}) } : { message: String(e) };

/** Call once, before anything else can fail. */
export function initDiagnostics(): void {
  const dir = app.getPath("logs");
  mkdirSync(dir, { recursive: true });
  file = join(dir, "errors.jsonl");
  // Native crashes: keep a local minidump (nothing is uploaded) and summarize macOS's own crash
  // report on the next start.
  crashReporter.start({ uploadToServer: false });
  process.on("uncaughtException", (e) => {
    report({ source: "main", level: "error", ...errText(e) });
  });
  process.on("unhandledRejection", (e) => {
    report({ source: "main", level: "error", ...errText(e) });
  });
  app.on("child-process-gone", (_e, d) => {
    if (d.reason !== "clean-exit")
      report({
        source: "main",
        level: "error",
        message: `${d.type} process gone: ${d.reason} (exit ${String(d.exitCode)})`,
      });
  });
  for (const crash of previousCrashes(dir)) report({ source: "crash", level: "error", ...crash });
}

/** Renderer problems: console errors/warnings, load failures, crashes (reloaded). */
export function watchRenderer(wc: WebContents): void {
  // Electron 33's WebContents passes these positionally (the details object came later).
  wc.on("console-message", (_e, level, message, line, sourceId) => {
    if (level < WARNING) return;
    if (message.startsWith("Uncaught")) return; // already reported, with its stack, by the page
    if (notAFault(message)) return;
    report({
      source: "renderer",
      level: level >= ERROR ? "error" : "warn",
      message,
      where: `${sourceId.split("/").pop() ?? ""}:${String(line)}`,
    });
  });
  wc.on("render-process-gone", (_e, d) => {
    report({
      source: "renderer",
      level: "error",
      message: `renderer gone: ${d.reason} (exit ${String(d.exitCode)}), reloading`,
    });
    if (d.reason === "clean-exit") return;
    setTimeout(() => {
      if (!wc.isDestroyed()) wc.reload();
    }, RELOAD_AFTER_MS);
  });
  wc.on("did-fail-load", (_e, code, desc, url) => {
    report({ source: "renderer", level: "error", message: `load failed ${String(code)} ${desc}`, where: url });
  });
  wc.on("preload-error", (_e, path, e) => {
    report({ source: "renderer", level: "error", ...errText(e), where: path });
  });
}
