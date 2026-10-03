// Diagnostics: everything that goes wrong lands in one JSONL file, so it can be read without
// anyone having to notice and copy it. ~/Library/Logs/note-sidebar/errors.jsonl, one problem per
// line: { at, source, level, message, stack?, where? }. Capped at ~1MB (one rotated file kept).
import { app, crashReporter, type WebContents } from "electron";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type Source = "main" | "renderer" | "native" | "crash";
export interface Problem {
  source: Source;
  level: "error" | "warn";
  message: string;
  stack?: string;
  where?: string;
}

const MAX_BYTES = 1_000_000;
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

const errText = (e: unknown) => (e instanceof Error ? { message: e.message, stack: e.stack } : { message: String(e) });

/** Call once, before anything else can fail. */
export function initDiagnostics(): void {
  const dir = app.getPath("logs");
  mkdirSync(dir, { recursive: true });
  file = join(dir, "errors.jsonl");
  // Native crashes: keep a local minidump (nothing is uploaded) and summarize macOS's own crash
  // report on the next start.
  crashReporter.start({ uploadToServer: false });
  process.on("uncaughtException", (e) => report({ source: "main", level: "error", ...errText(e) }));
  process.on("unhandledRejection", (e) => report({ source: "main", level: "error", ...errText(e) }));
  app.on("child-process-gone", (_e, d) => {
    if (d.reason !== "clean-exit") report({ source: "main", level: "error", message: `${d.type} process gone: ${d.reason} (exit ${d.exitCode})` });
  });
  reportPreviousCrash(dir);
}

/** Renderer problems: console errors/warnings, load failures, crashes (reloaded). */
export function watchRenderer(wc: WebContents): void {
  wc.on("console-message", (_e, level, message, line, sourceId) => {
    if (level < 2) return; // 2 = warning, 3 = error
    if (message.startsWith("Uncaught")) return; // already reported, with its stack, by the page
    report({ source: "renderer", level: level >= 3 ? "error" : "warn", message, where: `${sourceId.split("/").pop()}:${line}` });
  });
  wc.on("render-process-gone", (_e, d) => {
    report({ source: "renderer", level: "error", message: `renderer gone: ${d.reason} (exit ${d.exitCode}), reloading` });
    if (d.reason !== "clean-exit") setTimeout(() => !wc.isDestroyed() && wc.reload(), 500);
  });
  wc.on("did-fail-load", (_e, code, desc, url) => report({ source: "renderer", level: "error", message: `load failed ${code} ${desc}`, where: url }));
  wc.on("preload-error", (_e, path, e) => report({ source: "renderer", level: "error", ...errText(e), where: path }));
}

/** If the last run died natively, macOS left a .ips report; put its gist in the log. */
function reportPreviousCrash(dir: string): void {
  const marker = join(dir, "last-start");
  let since = 0;
  try {
    since = Number(readFileSync(marker, "utf8")) || 0;
  } catch {
    /* first run */
  }
  try {
    writeFileSync(marker, String(Date.now()));
  } catch {
    /* ignore */
  }
  if (!since) return;
  const reports = join(homedir(), "Library/Logs/DiagnosticReports");
  let names: string[] = [];
  try {
    names = readdirSync(reports).filter((n) => /^Electron.*\.ips$/.test(n));
  } catch {
    return;
  }
  for (const name of names) {
    const path = join(reports, name);
    try {
      if (statSync(path).mtimeMs < since) continue;
      const text = readFileSync(path, "utf8");
      const body = JSON.parse(text.slice(text.indexOf("\n") + 1)) as {
        exception?: { type?: string; signal?: string };
        faultingThread?: number;
        threads?: { frames?: { imageIndex?: number; symbol?: string; imageOffset?: number }[] }[];
        usedImages?: { name?: string }[];
        procPath?: string;
      };
      const thread = body.threads?.[body.faultingThread ?? 0];
      const frames = (thread?.frames ?? [])
        .slice(0, 8)
        .map((f) => `${body.usedImages?.[f.imageIndex ?? -1]?.name ?? "?"} ${f.symbol ?? `+${f.imageOffset ?? "?"}`}`)
        .join("\n");
      report({
        source: "crash",
        level: "error",
        message: `previous run crashed: ${body.exception?.type ?? "?"} ${body.exception?.signal ?? ""}`.trim(),
        stack: frames,
        where: path,
      });
    } catch {
      /* unreadable report: skip */
    }
  }
}
