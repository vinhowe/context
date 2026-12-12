// Always-on, security-hardened Unix-domain-socket debug daemon for Context.app.
//
// Security invariants:
//   1. Zero TCP ports (no --remote-debugging-port, no remote-allow-origins=*).
//   2. Owner-only filesystem boundary: <userData>/debug/ (0700), daemon.sock (0600),
//      per-boot 256-bit random bearer token (0600, rotated on every start, verified with timingSafeEqual).
//   3. Strict target allowlist: only Context app shells enrolled via `watchRenderer` (never
//      embedded BrowserManager tabs or DevTools), plus URL allowlist (`app://sidebar/` or dev loopback).
//   4. Fail-closed `<html data-private>` privacy gate enforced in the main process before every
//      DOM, layout, state, screenshot, eval, or console read.
//   5. Bounded memory/CPU: capped connections, line sizes, console/audit rings, eval timeouts, and payloads.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { BrowserWindow, type WebContents } from "electron";
import type { Breadcrumb, BuildMeta } from "$shared/crashes";
import {
  DEBUG_PROTOCOL_VERSION,
  DEFAULT_CONSOLE_LIMIT,
  DEFAULT_DOM_LIMIT,
  DEFAULT_EVAL_TIMEOUT_MS,
  DEFAULT_LAYOUT_LIMIT,
  MAX_EVAL_RESULT_BYTES,
  MAX_REQUEST_BYTES,
  MAX_RESPONSE_BYTES,
  parseDebugRequest,
  type DebugAuditEntry,
  type DebugAuditResult,
  type DebugConsoleEntry,
  type DebugConsoleParams,
  type DebugConsoleResult,
  type DebugDiagResult,
  type DebugDomParams,
  type DebugDomResult,
  type DebugErrorCode,
  type DebugEvalParams,
  type DebugEvalResult,
  type DebugLayoutParams,
  type DebugLayoutResult,
  type DebugLogLevel,
  type DebugPingResult,
  type DebugRequestEnvelope,
  type DebugResponseEnvelope,
  type DebugScreenshotParams,
  type DebugScreenshotResult,
  type DebugStateResult,
  type DebugTargetInfo,
  type DebugTargetsResult,
} from "$shared/debug-protocol";
import { getDiagSnapshot, recordBreadcrumb, subscribeDiagProblems, subscribeWatchedShells } from "./diag.js";

const MAX_CLIENTS = 8;
const CLIENT_IDLE_MS = 60_000;
const CONSOLE_RING_CAPACITY = 1_000;
const AUDIT_RING_CAPACITY = 100;
const PRIVACY_CHECK_TIMEOUT_MS = 2_000;
const INSPECT_TIMEOUT_MS = 5_000;
const SCREENSHOT_TIMEOUT_MS = 10_000;
const MAX_UNIX_PATH_BYTES = 100;

export interface DebugShellAdapter {
  readonly id: string;
  readonly webContentsId: number;
  readonly role: string;
  isDestroyed(): boolean;
  getURL(): string;
  getTitle(): string;
  isVisible(): boolean;
  isFocused(): boolean;
  getBounds(): { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | undefined;
  executeJavaScript(code: string): Promise<unknown>;
  capturePng(opts?: { readonly colorScheme?: "light" | "dark"; readonly fullPage?: boolean }): Promise<{
    readonly width: number;
    readonly height: number;
    readonly base64: string;
  }>;
  onConsole(
    cb: (entry: { readonly level: DebugLogLevel; readonly message: string; readonly where?: string }) => void,
  ): () => void;
  onDestroyed(cb: () => void): () => void;
}

export interface DebugDaemonOptions {
  readonly debugDir: string;
  readonly build?: BuildMeta;
  readonly getDiag?: () => {
    readonly build?: BuildMeta;
    readonly breadcrumbs: readonly Breadcrumb[];
    readonly recentProblems: readonly {
      readonly at: number;
      readonly source: "main" | "renderer" | "native" | "crash";
      readonly level: "error" | "warn";
      readonly message: string;
      readonly where?: string;
      readonly stack?: string;
    }[];
  };
  readonly onAudit?: (entry: DebugAuditEntry) => void;
}

class DaemonError extends Error {
  readonly code: DebugErrorCode;
  constructor(code: DebugErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** Defense-in-depth URL check: only Context's own shell pages may ever be inspected. */
export function isAllowedShellUrl(rawUrl: string): boolean {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "app:" && parsed.hostname === "sidebar") return true;
    if (parsed.protocol === "http:" && (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost")) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function constantTimeTokenMatch(expected: string, actual: string): boolean {
  if (!expected || !actual) return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(actual, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new DaemonError("TIMEOUT", `${label} timed out after ${String(ms)}ms`));
    }, ms);
    timer.unref();
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

function probeUnixSocketAlive(socketPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = createConnection(socketPath);
    const done = (alive: boolean) => {
      sock.removeAllListeners();
      sock.destroy();
      resolve(alive);
    };
    const timer = setTimeout(() => done(false), 500);
    timer.unref();
    sock.once("connect", () => {
      clearTimeout(timer);
      done(true);
    });
    sock.once("error", () => {
      clearTimeout(timer);
      done(false);
    });
  });
}

function mapElectronConsoleLevel(level: string): DebugLogLevel {
  if (level === "error") return "error";
  if (level === "warning") return "warn";
  if (level === "info") return "info";
  return "debug";
}

function electronShellAdapter(wc: WebContents, role: string): DebugShellAdapter {
  const id = `${role}:${String(wc.id)}`;
  const ownerWindow = () => {
    try {
      return BrowserWindow.fromWebContents(wc);
    } catch {
      return null;
    }
  };
  return {
    id,
    webContentsId: wc.id,
    role,
    isDestroyed: () => wc.isDestroyed(),
    getURL: () => (wc.isDestroyed() ? "" : wc.getURL()),
    getTitle: () => (wc.isDestroyed() ? "" : wc.getTitle()),
    isVisible: () => {
      if (wc.isDestroyed()) return false;
      const win = ownerWindow();
      if (win && !win.isDestroyed()) return win.isVisible();
      return true;
    },
    isFocused: () => !wc.isDestroyed() && wc.isFocused(),
    getBounds: () => {
      const win = ownerWindow();
      if (!win || win.isDestroyed()) return undefined;
      const b = win.getBounds();
      return { x: b.x, y: b.y, width: b.width, height: b.height };
    },
    executeJavaScript: (code) => {
      if (wc.isDestroyed()) return Promise.reject(new DaemonError("TARGET_NOT_FOUND", `target ${id} is destroyed`));
      return wc.executeJavaScript(code, false);
    },
    capturePng: async (opts) => {
      if (wc.isDestroyed()) throw new DaemonError("TARGET_NOT_FOUND", `target ${id} is destroyed`);
      if (!opts?.colorScheme && !opts?.fullPage) {
        const img = await wc.capturePage();
        const size = img.getSize();
        const png = img.toPNG();
        return { width: size.width, height: size.height, base64: png.toString("base64") };
      }
      // Only attach wc.debugger when CDP-specific emulation or fullPage capture is explicitly asked.
      const wasAttached = wc.debugger.isAttached();
      if (!wasAttached) {
        try {
          wc.debugger.attach("1.3");
        } catch (e) {
          throw new DaemonError(
            "INTERNAL_ERROR",
            `could not attach debugger (is DevTools open?): ${e instanceof Error ? e.message : String(e)}`,
          );
        }
      }
      try {
        if (opts.colorScheme) {
          await wc.debugger.sendCommand("Emulation.setEmulatedMedia", {
            features: [{ name: "prefers-color-scheme", value: opts.colorScheme }],
          });
        }
        const res = (await wc.debugger.sendCommand("Page.captureScreenshot", {
          format: "png",
          captureBeyondViewport: opts.fullPage === true,
        })) as { data?: string };
        const base64 = typeof res.data === "string" ? res.data : "";
        const metrics = (await wc.executeJavaScript("({ w: window.innerWidth, h: window.innerHeight })", false)) as {
          w?: number;
          h?: number;
        };
        return {
          width: typeof metrics.w === "number" ? metrics.w : 0,
          height: typeof metrics.h === "number" ? metrics.h : 0,
          base64,
        };
      } finally {
        if (opts.colorScheme) {
          await wc.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [] }).catch(() => undefined);
        }
        if (!wasAttached && !wc.isDestroyed() && wc.debugger.isAttached()) {
          wc.debugger.detach();
        }
      }
    },
    onConsole: (cb) => {
      const handler = (
        ev: Electron.Event & { level: string; message: string; sourceId: string; lineNumber: number },
      ) => {
        const src = ev.sourceId ? (ev.sourceId.split("/").pop() ?? ev.sourceId) : "";
        const where = src ? `${src}:${String(ev.lineNumber)}` : undefined;
        cb({
          level: mapElectronConsoleLevel(ev.level),
          message: ev.message.slice(0, 4_000),
          ...(where ? { where } : {}),
        });
      };
      wc.on("console-message", handler as never);
      return () => {
        if (!wc.isDestroyed()) wc.removeListener("console-message", handler as never);
      };
    },
    onDestroyed: (cb) => {
      wc.once("destroyed", cb);
      return () => {
        if (!wc.isDestroyed()) wc.removeListener("destroyed", cb);
      };
    },
  };
}

function buildDomInspectScript(selector: string | undefined, limit: number, includeStyles: boolean): string {
  return `(() => {
    const pickData = (el) => {
      const out = {};
      for (const attr of el.attributes) {
        if (attr.name.startsWith("data-")) out[attr.name] = String(attr.value).slice(0, 120);
      }
      return out;
    };
    const round = (n) => Math.round(n * 100) / 100;
    const rectOf = (el) => {
      const r = el.getBoundingClientRect();
      return { x: round(r.x), y: round(r.y), width: round(r.width), height: round(r.height), top: round(r.top), right: round(r.right), bottom: round(r.bottom), left: round(r.left) };
    };
    const active = document.activeElement instanceof HTMLElement ? {
      tag: document.activeElement.tagName.toLowerCase(),
      id: document.activeElement.id || null,
      role: document.activeElement.getAttribute("role"),
      dataAttrs: pickData(document.activeElement),
    } : null;
    const sel = ${JSON.stringify(selector ?? null)};
    const all = sel ? Array.from(document.querySelectorAll(sel)) : (document.activeElement ? [document.activeElement] : []);
    const cap = ${String(limit)};
    const includeStyles = ${String(includeStyles)};
    const nodes = all.slice(0, cap).map((el, index) => {
      const cs = getComputedStyle(el);
      const r = rectOf(el);
      const visible = cs.display !== "none" && cs.visibility !== "hidden" && Number(cs.opacity) > 0 && r.width > 0 && r.height > 0;
      const base = {
        index,
        tag: el.tagName.toLowerCase(),
        id: el.id || null,
        classes: Array.from(el.classList).slice(0, 24),
        role: el.getAttribute("role"),
        ariaLabel: el.getAttribute("aria-label"),
        dataAttrs: pickData(el),
        text: (el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 240),
        visible,
        focused: el === document.activeElement,
        rect: r,
      };
      if (includeStyles) {
        base.styles = {
          display: cs.display,
          position: cs.position,
          fontSize: cs.fontSize,
          lineHeight: cs.lineHeight,
          color: cs.color,
          backgroundColor: cs.backgroundColor,
          padding: cs.padding,
          margin: cs.margin,
          border: cs.border,
          opacity: cs.opacity,
          zIndex: cs.zIndex,
        };
      }
      return base;
    });
    return { selector: sel, matched: all.length, truncated: all.length > cap, activeElement: active, nodes };
  })()`;
}

function buildLayoutInspectScript(selector: string, limit: number, measureGaps: boolean): string {
  return `(() => {
    const round = (n) => Math.round(n * 100) / 100;
    const rectOf = (el) => {
      const r = el.getBoundingClientRect();
      return { x: round(r.x), y: round(r.y), width: round(r.width), height: round(r.height), top: round(r.top), right: round(r.right), bottom: round(r.bottom), left: round(r.left) };
    };
    const all = Array.from(document.querySelectorAll(${JSON.stringify(selector)}));
    const cap = ${String(limit)};
    const nodes = all.slice(0, cap).map((el, index) => {
      const cs = getComputedStyle(el);
      const r = rectOf(el);
      const dataKey = el.getAttribute("data-sidebar-row") || el.getAttribute("data-testid") || el.getAttribute("data-key") || null;
      return {
        index,
        tag: el.tagName.toLowerCase(),
        id: el.id || null,
        dataKey,
        rect: r,
        display: cs.display,
        position: cs.position,
        fontSize: cs.fontSize,
        lineHeight: cs.lineHeight,
        fontFamily: cs.fontFamily,
        padding: cs.padding,
        borderWidth: cs.borderWidth,
        overflowX: cs.overflowX,
        overflowY: cs.overflowY,
        clipped: el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1,
      };
    });
    const out = {
      selector: ${JSON.stringify(selector)},
      matched: all.length,
      truncated: all.length > cap,
      viewport: { width: window.innerWidth, height: window.innerHeight, devicePixelRatio: window.devicePixelRatio },
      nodes,
    };
    if (${String(measureGaps)} && nodes.length > 1) {
      const gaps = [];
      for (let i = 0; i < nodes.length - 1; i++) {
        gaps.push({
          fromIndex: i,
          toIndex: i + 1,
          verticalGapPx: round(nodes[i + 1].rect.top - nodes[i].rect.bottom),
          horizontalOffsetPx: round(nodes[i + 1].rect.left - nodes[i].rect.left),
        });
      }
      out.gaps = gaps;
    }
    return out;
  })()`;
}

function buildStateInspectScript(): string {
  return `(() => {
    const docAttrs = {};
    for (const attr of document.documentElement.attributes) {
      docAttrs[attr.name] = String(attr.value).slice(0, 120);
    }
    const active = document.activeElement instanceof HTMLElement ? (() => {
      const dataAttrs = {};
      for (const attr of document.activeElement.attributes) {
        if (attr.name.startsWith("data-")) dataAttrs[attr.name] = String(attr.value).slice(0, 120);
      }
      return {
        tag: document.activeElement.tagName.toLowerCase(),
        id: document.activeElement.id || null,
        classes: Array.from(document.activeElement.classList).slice(0, 16),
        dataAttrs,
      };
    })() : null;
    let appState = null;
    try {
      const hook = window.__contextDebug;
      if (hook && typeof hook.snapshot === "function") appState = hook.snapshot();
    } catch (e) {
      appState = { error: e instanceof Error ? e.message : String(e) };
    }
    return {
      url: location.href,
      title: document.title,
      documentAttrs: docAttrs,
      activeElement: active,
      appState,
    };
  })()`;
}

function buildSafeEvalScript(expression: string): string {
  // Wraps the expression in an async IIFE with safe circular-reference/DOMRect/Error JSON encoding.
  return `(async () => {
    const __result = await (${expression});
    const seen = new WeakSet();
    const sanitize = (v, depth) => {
      if (v === null || v === undefined) return v;
      if (typeof v === "boolean" || typeof v === "number" || typeof v === "string") return v;
      if (typeof v === "bigint") return v.toString();
      if (typeof v === "function") return "[Function " + (v.name || "anonymous") + "]";
      if (v instanceof Error) return { name: v.name, message: v.message, stack: v.stack };
      if (depth > 8) return "[MaxDepth]";
      if (typeof DOMRect !== "undefined" && v instanceof DOMRect) {
        return { x: v.x, y: v.y, width: v.width, height: v.height, top: v.top, right: v.right, bottom: v.bottom, left: v.left };
      }
      if (typeof HTMLElement !== "undefined" && v instanceof HTMLElement) {
        return { tag: v.tagName.toLowerCase(), id: v.id || null, className: v.className || "" };
      }
      if (typeof v === "object") {
        if (seen.has(v)) return "[Circular]";
        seen.add(v);
        if (Array.isArray(v)) return v.slice(0, 500).map((x) => sanitize(x, depth + 1));
        const out = {};
        for (const [k, val] of Object.entries(v).slice(0, 200)) out[k] = sanitize(val, depth + 1);
        return out;
      }
      return String(v);
    };
    return sanitize(__result, 0);
  })()`;
}

export class ContextDebugDaemon {
  readonly debugDir: string;
  readonly socketPath: string;
  readonly tokenPath: string;

  private readonly build: BuildMeta | undefined;
  private readonly getDiag: NonNullable<DebugDaemonOptions["getDiag"]>;
  private readonly onAudit: ((entry: DebugAuditEntry) => void) | undefined;

  private server: Server | null = null;
  private token = "";
  private startedAtMs = 0;
  private startedAtIso = "";
  private readonly sockets = new Set<Socket>();
  private readonly targets = new Map<
    string,
    { readonly adapter: DebugShellAdapter; readonly cleanups: (() => void)[] }
  >();
  private readonly consoleRing: DebugConsoleEntry[] = [];
  private consoleSeq = 0;
  private consoleDropped = 0;
  private readonly auditRing: DebugAuditEntry[] = [];
  private diagUnsub: (() => void) | null = null;
  private shellsUnsub: (() => void) | null = null;

  constructor(opts: DebugDaemonOptions) {
    this.debugDir = opts.debugDir;
    this.socketPath = join(opts.debugDir, "daemon.sock");
    this.tokenPath = join(opts.debugDir, "token");
    this.build = opts.build;
    this.getDiag = opts.getDiag ?? getDiagSnapshot;
    this.onAudit = opts.onAudit;
  }

  /** Register a Context shell adapter directly (used by both Electron wiring and unit tests). */
  registerTarget(adapter: DebugShellAdapter): () => void {
    if (this.targets.has(adapter.id)) return () => undefined;
    const cleanups: (() => void)[] = [];
    cleanups.push(
      adapter.onConsole((ev) => {
        this.pushConsole({
          source: "renderer",
          target: adapter.id,
          level: ev.level,
          message: ev.message,
          ...(ev.where ? { where: ev.where } : {}),
        });
      }),
    );
    const remove = () => {
      const rec = this.targets.get(adapter.id);
      if (!rec) return;
      this.targets.delete(adapter.id);
      for (const fn of rec.cleanups) {
        try {
          fn();
        } catch {
          /* ignore cleanup error */
        }
      }
    };
    cleanups.push(adapter.onDestroyed(remove));
    this.targets.set(adapter.id, { adapter, cleanups });
    return remove;
  }

  /** Subscribe to Electron's `diag.ts` watched shells and problem stream. */
  attachElectronDiagnostics(): void {
    this.shellsUnsub?.();
    this.shellsUnsub = subscribeWatchedShells(({ wc, label }) => {
      this.registerTarget(electronShellAdapter(wc, label));
    });
    this.diagUnsub?.();
    this.diagUnsub = subscribeDiagProblems((p) => {
      this.pushConsole({
        source: p.source,
        target: p.source === "renderer" ? (p.where?.split(":")[0] ?? "renderer") : "main",
        level: p.level,
        message: p.message,
        ...(p.where ? { where: p.where } : {}),
        ...(p.stack ? { stack: p.stack } : {}),
      });
    });
  }

  private pushConsole(entry: Omit<DebugConsoleEntry, "seq" | "at">): void {
    this.consoleSeq += 1;
    const rec: DebugConsoleEntry = { seq: this.consoleSeq, at: Date.now(), ...entry };
    this.consoleRing.push(rec);
    if (this.consoleRing.length > CONSOLE_RING_CAPACITY) {
      this.consoleRing.shift();
      this.consoleDropped += 1;
    }
  }

  /** Create 0700 dir, rotate 0600 per-boot token, bind 0600 Unix socket. */
  async start(): Promise<void> {
    if (this.server) return;
    if (Buffer.byteLength(this.socketPath, "utf8") >= MAX_UNIX_PATH_BYTES) {
      throw new Error(`Unix socket path exceeds ${String(MAX_UNIX_PATH_BYTES)} bytes: ${this.socketPath}`);
    }
    mkdirSync(this.debugDir, { recursive: true, mode: 0o700 });
    chmodSync(this.debugDir, 0o700);

    if (existsSync(this.socketPath)) {
      const st = lstatSync(this.socketPath);
      if (!st.isSocket()) {
        throw new Error(`Refusing to overwrite non-socket file at ${this.socketPath}`);
      }
      const alive = await probeUnixSocketAlive(this.socketPath);
      if (alive) {
        throw new Error(`Another Context debug daemon is already listening at ${this.socketPath}`);
      }
      unlinkSync(this.socketPath);
    }

    this.token = randomBytes(32).toString("hex");
    const tmpToken = `${this.tokenPath}.${String(process.pid)}.tmp`;
    writeFileSync(tmpToken, `${this.token}\n`, { encoding: "utf8", mode: 0o600 });
    chmodSync(tmpToken, 0o600);
    renameSync(tmpToken, this.tokenPath);
    chmodSync(this.tokenPath, 0o600);

    this.startedAtMs = Date.now();
    this.startedAtIso = new Date(this.startedAtMs).toISOString();

    const srv = createServer((socket) => this.handleConnection(socket));
    await new Promise<void>((resolve, reject) => {
      srv.once("error", reject);
      srv.listen(this.socketPath, () => {
        srv.removeListener("error", reject);
        resolve();
      });
    });
    chmodSync(this.socketPath, 0o600);
    this.server = srv;
  }

  /** Cleanly close server, disconnect clients, and unlink socket + token. */
  async stop(): Promise<void> {
    this.shellsUnsub?.();
    this.shellsUnsub = null;
    this.diagUnsub?.();
    this.diagUnsub = null;
    for (const sock of this.sockets) sock.destroy();
    this.sockets.clear();
    const srv = this.server;
    this.server = null;
    if (srv) {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
    for (const target of [...this.targets.values()]) {
      for (const fn of target.cleanups) {
        try {
          fn();
        } catch {
          /* ignore */
        }
      }
    }
    this.targets.clear();
    this.token = "";
    try {
      if (existsSync(this.socketPath) && lstatSync(this.socketPath).isSocket()) unlinkSync(this.socketPath);
    } catch {
      /* ignore */
    }
    try {
      if (existsSync(this.tokenPath)) unlinkSync(this.tokenPath);
    } catch {
      /* ignore */
    }
  }

  private handleConnection(socket: Socket): void {
    if (this.sockets.size >= MAX_CLIENTS) {
      socket.end(
        `${JSON.stringify({
          v: DEBUG_PROTOCOL_VERSION,
          id: "",
          ok: false,
          error: { code: "INTERNAL_ERROR", message: "too many concurrent debug connections" },
        })}\n`,
      );
      return;
    }
    this.sockets.add(socket);
    socket.setEncoding("utf8");
    socket.setTimeout(CLIENT_IDLE_MS, () => socket.destroy());

    let buffer = "";
    const cleanup = () => {
      this.sockets.delete(socket);
    };
    socket.once("close", cleanup);
    socket.once("error", cleanup);

    socket.on("data", (chunk: string) => {
      buffer += chunk;
      if (Buffer.byteLength(buffer, "utf8") > MAX_REQUEST_BYTES) {
        this.writeEnvelope(socket, {
          v: DEBUG_PROTOCOL_VERSION,
          id: "",
          ok: false,
          error: { code: "PAYLOAD_TOO_LARGE", message: `request exceeds ${String(MAX_REQUEST_BYTES)} bytes` },
        });
        socket.destroy();
        return;
      }
      let idx = buffer.indexOf("\n");
      while (idx >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (line.length > 0) void this.handleLine(socket, line);
        idx = buffer.indexOf("\n");
      }
    });
  }

  private writeEnvelope(socket: Socket, env: DebugResponseEnvelope): void {
    if (socket.destroyed) return;
    const serialized = `${JSON.stringify(env)}\n`;
    if (Buffer.byteLength(serialized, "utf8") > MAX_RESPONSE_BYTES) {
      socket.write(
        `${JSON.stringify({
          v: DEBUG_PROTOCOL_VERSION,
          id: env.id,
          ok: false,
          error: { code: "PAYLOAD_TOO_LARGE", message: `response exceeds ${String(MAX_RESPONSE_BYTES)} bytes` },
        })}\n`,
      );
      return;
    }
    socket.write(serialized);
  }

  private recordAudit(entry: DebugAuditEntry): void {
    this.auditRing.push(entry);
    if (this.auditRing.length > AUDIT_RING_CAPACITY) this.auditRing.shift();
    this.onAudit?.(entry);
  }

  private async handleLine(socket: Socket, line: string): Promise<void> {
    let raw: unknown;
    try {
      raw = JSON.parse(line) as unknown;
    } catch {
      this.writeEnvelope(socket, {
        v: DEBUG_PROTOCOL_VERSION,
        id: "",
        ok: false,
        error: { code: "INVALID_REQUEST", message: "malformed JSON" },
      });
      return;
    }

    const parsed = parseDebugRequest(raw);
    if (!parsed.ok) {
      this.writeEnvelope(socket, {
        v: DEBUG_PROTOCOL_VERSION,
        id: parsed.id,
        ok: false,
        error: { code: parsed.code, message: parsed.message },
      });
      return;
    }

    const req = parsed.request;
    const started = Date.now();
    const targetParam = "target" in req.params && typeof req.params.target === "string" ? req.params.target : null;

    if (!constantTimeTokenMatch(this.token, req.token)) {
      this.recordAudit({
        at: new Date().toISOString(),
        method: req.method,
        target: targetParam,
        ok: false,
        durationMs: Date.now() - started,
        errorCode: "UNAUTHORIZED",
      });
      this.writeEnvelope(socket, {
        v: DEBUG_PROTOCOL_VERSION,
        id: req.id,
        ok: false,
        error: { code: "UNAUTHORIZED", message: "invalid or missing daemon token" },
      });
      return;
    }

    try {
      const result = await this.dispatch(req);
      this.recordAudit({
        at: new Date().toISOString(),
        method: req.method,
        target: targetParam,
        ok: true,
        durationMs: Date.now() - started,
      });
      this.writeEnvelope(socket, { v: DEBUG_PROTOCOL_VERSION, id: req.id, ok: true, result });
    } catch (e) {
      const code: DebugErrorCode = e instanceof DaemonError ? e.code : "INTERNAL_ERROR";
      const message = e instanceof Error ? e.message : String(e);
      this.recordAudit({
        at: new Date().toISOString(),
        method: req.method,
        target: targetParam,
        ok: false,
        durationMs: Date.now() - started,
        errorCode: code,
      });
      this.writeEnvelope(socket, {
        v: DEBUG_PROTOCOL_VERSION,
        id: req.id,
        ok: false,
        error: { code, message },
      });
    }
  }

  private liveAdapters(): DebugShellAdapter[] {
    const out: DebugShellAdapter[] = [];
    for (const [id, rec] of this.targets) {
      if (rec.adapter.isDestroyed()) {
        this.targets.delete(id);
        continue;
      }
      out.push(rec.adapter);
    }
    return out;
  }

  /** Fail-closed `<html data-private>` check executed inside the target shell. */
  private async checkPrivateFailClosed(adapter: DebugShellAdapter): Promise<boolean> {
    if (adapter.isDestroyed()) return true;
    const url = adapter.getURL();
    if (!isAllowedShellUrl(url)) return true;
    try {
      const val = await withTimeout(
        adapter.executeJavaScript("document.documentElement.hasAttribute('data-private')"),
        PRIVACY_CHECK_TIMEOUT_MS,
        "privacy check",
      );
      return val !== false;
    } catch {
      return true;
    }
  }

  private resolveTarget(selector: string | undefined): DebugShellAdapter {
    const live = this.liveAdapters();
    if (live.length === 0) throw new DaemonError("TARGET_NOT_FOUND", "no live Context shell windows available");

    let chosen: DebugShellAdapter | undefined;
    if (!selector) {
      chosen = live.find((a) => a.role === "context") ?? live.find((a) => a.role === "sidebar") ?? live[0];
    } else {
      chosen =
        live.find((a) => a.id === selector) ??
        live.find((a) => a.role === selector) ??
        live.find((a) => String(a.webContentsId) === selector) ??
        live.find((a) => a.role.startsWith(selector));
    }

    if (!chosen) {
      throw new DaemonError(
        "TARGET_NOT_FOUND",
        `no Context shell matching "${selector ?? ""}" (available: ${live.map((a) => a.id).join(", ")})`,
      );
    }
    if (!isAllowedShellUrl(chosen.getURL())) {
      throw new DaemonError("FORBIDDEN_TARGET", `target ${chosen.id} URL is outside allowed Context shell origins`);
    }
    return chosen;
  }

  private async resolveNonPrivateTarget(selector: string | undefined): Promise<DebugShellAdapter> {
    const adapter = this.resolveTarget(selector);
    if (await this.checkPrivateFailClosed(adapter)) {
      throw new DaemonError(
        "PRIVATE_MODE_ACTIVE",
        `refused: ${adapter.id} is in private mode (<html data-private>) or could not be verified non-private`,
      );
    }
    return adapter;
  }

  private async toTargetInfo(adapter: DebugShellAdapter): Promise<DebugTargetInfo> {
    const url = adapter.getURL();
    const isPrivate = await this.checkPrivateFailClosed(adapter);
    const bounds = adapter.getBounds();
    return {
      id: adapter.id,
      webContentsId: adapter.webContentsId,
      role: adapter.role,
      title: isPrivate ? "[private]" : adapter.getTitle(),
      url: isAllowedShellUrl(url) ? url : "[restricted]",
      visible: adapter.isVisible(),
      focused: adapter.isFocused(),
      private: isPrivate,
      ...(bounds ? { bounds } : {}),
    };
  }

  private async dispatch(req: DebugRequestEnvelope): Promise<unknown> {
    switch (req.method) {
      case "ping":
        return this.handlePing();
      case "targets":
        return this.handleTargets();
      case "console":
        return this.handleConsole(req.params);
      case "diag":
        return this.handleDiag();
      case "state":
        return this.handleState(req.params as { target?: string });
      case "dom":
        return this.handleDom(req.params);
      case "layout":
        return this.handleLayout(req.params as DebugLayoutParams);
      case "screenshot":
        return this.handleScreenshot(req.params as DebugScreenshotParams);
      case "eval":
        return this.handleEval(req.params as DebugEvalParams);
      case "audit":
        return this.handleAudit((req.params as { limit?: number }).limit);
    }
  }

  private handlePing(): DebugPingResult {
    const diag = this.getDiag();
    const build = this.build ?? diag.build;
    return {
      pid: process.pid,
      uptimeMs: Date.now() - this.startedAtMs,
      platform: process.platform,
      arch: process.arch,
      ...(process.versions.electron ? { electron: process.versions.electron } : {}),
      ...(process.versions.node ? { node: process.versions.node } : {}),
      ...(build ? { build } : {}),
      startedAt: this.startedAtIso,
      targetCount: this.liveAdapters().length,
    };
  }

  private async handleTargets(): Promise<DebugTargetsResult> {
    const live = this.liveAdapters().filter((a) => isAllowedShellUrl(a.getURL()));
    const targets = await Promise.all(live.map((a) => this.toTargetInfo(a)));
    return { targets };
  }

  private async handleConsole(params: DebugConsoleParams): Promise<DebugConsoleResult> {
    const privateTargetIds = new Set<string>();
    const privateRoles = new Set<string>();
    for (const adapter of this.liveAdapters()) {
      if (await this.checkPrivateFailClosed(adapter)) {
        privateTargetIds.add(adapter.id);
        privateRoles.add(adapter.role);
      }
    }
    if (params.target) {
      const adapter = this.resolveTarget(params.target);
      if (privateTargetIds.has(adapter.id)) {
        throw new DaemonError("PRIVATE_MODE_ACTIVE", `refused: ${adapter.id} is in private mode`);
      }
    }

    const levelOrder: Record<DebugLogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };
    const minLevel = params.level ? levelOrder[params.level] : 0;
    const searchLower = params.search?.toLowerCase();
    const includeMain = params.includeMain ?? !params.target;

    let redactedCount = 0;
    const filtered: DebugConsoleEntry[] = [];
    for (const entry of this.consoleRing) {
      if (privateTargetIds.has(entry.target) || privateRoles.has(entry.target)) {
        redactedCount += 1;
        continue;
      }
      if (params.sinceMs !== undefined && entry.at < params.sinceMs) continue;
      if (levelOrder[entry.level] < minLevel) continue;
      if (params.target) {
        const matchesTarget =
          entry.target === params.target ||
          entry.target.startsWith(`${params.target}:`) ||
          (includeMain && entry.target === "main");
        if (!matchesTarget) continue;
      } else if (!includeMain && entry.target === "main") {
        continue;
      }
      if (searchLower && !entry.message.toLowerCase().includes(searchLower)) continue;
      filtered.push(entry);
    }

    const limit = params.limit ?? DEFAULT_CONSOLE_LIMIT;
    const entries = filtered.slice(-limit);
    return {
      entries,
      totalCaptured: this.consoleSeq,
      dropped: this.consoleDropped,
      redactedCount,
    };
  }

  private async handleDiag(): Promise<DebugDiagResult> {
    const diag = this.getDiag();
    const privateRoles = new Set<string>();
    for (const adapter of this.liveAdapters()) {
      if (await this.checkPrivateFailClosed(adapter)) privateRoles.add(adapter.role);
    }
    const recentProblems: DebugConsoleEntry[] = diag.recentProblems
      .filter((p) => {
        if (p.source !== "renderer") return true;
        const role = p.where?.split(":")[0] ?? "";
        return !privateRoles.has(role);
      })
      .map((p, i) => ({
        seq: i + 1,
        at: p.at,
        source: p.source,
        target: p.source === "renderer" ? (p.where?.split(":")[0] ?? "renderer") : "main",
        level: p.level,
        message: p.message,
        ...(p.where ? { where: p.where } : {}),
        ...(p.stack ? { stack: p.stack } : {}),
      }));
    const build = this.build ?? diag.build;
    return {
      ...(build ? { build } : {}),
      breadcrumbs: diag.breadcrumbs,
      recentProblems,
    };
  }

  private async handleState(params: { readonly target?: string }): Promise<DebugStateResult> {
    const adapter = await this.resolveNonPrivateTarget(params.target);
    const [info, raw] = await Promise.all([
      this.toTargetInfo(adapter),
      withTimeout(adapter.executeJavaScript(buildStateInspectScript()), INSPECT_TIMEOUT_MS, "state inspect"),
    ]);
    const rec = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
    return {
      target: info,
      url: typeof rec.url === "string" ? rec.url : info.url,
      title: typeof rec.title === "string" ? rec.title : info.title,
      documentAttrs: (rec.documentAttrs ?? {}) as Readonly<Record<string, string>>,
      activeElement: (rec.activeElement ?? null) as DebugStateResult["activeElement"],
      appState: rec.appState ?? null,
      recentBreadcrumbs: this.getDiag().breadcrumbs.slice(-20),
    };
  }

  private async handleDom(params: DebugDomParams): Promise<DebugDomResult> {
    const adapter = await this.resolveNonPrivateTarget(params.target);
    const limit = params.limit ?? DEFAULT_DOM_LIMIT;
    const raw = await withTimeout(
      adapter.executeJavaScript(buildDomInspectScript(params.selector, limit, params.includeStyles === true)),
      INSPECT_TIMEOUT_MS,
      "dom inspect",
    );
    const rec = (typeof raw === "object" && raw !== null ? raw : {}) as Omit<DebugDomResult, "target">;
    return { ...rec, target: adapter.id };
  }

  private async handleLayout(params: DebugLayoutParams): Promise<DebugLayoutResult> {
    const adapter = await this.resolveNonPrivateTarget(params.target);
    const limit = params.limit ?? DEFAULT_LAYOUT_LIMIT;
    const raw = await withTimeout(
      adapter.executeJavaScript(buildLayoutInspectScript(params.selector, limit, params.measureGaps === true)),
      INSPECT_TIMEOUT_MS,
      "layout inspect",
    );
    const rec = (typeof raw === "object" && raw !== null ? raw : {}) as Omit<DebugLayoutResult, "target">;
    return { ...rec, target: adapter.id };
  }

  private async handleScreenshot(params: DebugScreenshotParams): Promise<DebugScreenshotResult> {
    const adapter = await this.resolveNonPrivateTarget(params.target);
    const shot = await withTimeout(
      adapter.capturePng({
        ...(params.colorScheme ? { colorScheme: params.colorScheme } : {}),
        ...(params.fullPage ? { fullPage: params.fullPage } : {}),
      }),
      SCREENSHOT_TIMEOUT_MS,
      "screenshot",
    );
    return {
      target: adapter.id,
      width: shot.width,
      height: shot.height,
      mimeType: "image/png",
      base64: shot.base64,
    };
  }

  private async handleEval(params: DebugEvalParams): Promise<DebugEvalResult> {
    const adapter = await this.resolveNonPrivateTarget(params.target);
    const timeoutMs = params.timeoutMs ?? DEFAULT_EVAL_TIMEOUT_MS;
    let raw: unknown;
    try {
      raw = await withTimeout(adapter.executeJavaScript(buildSafeEvalScript(params.expression)), timeoutMs, "eval");
    } catch (e) {
      if (e instanceof DaemonError) throw e;
      throw new DaemonError("EVAL_ERROR", e instanceof Error ? e.message : String(e));
    }
    const serialized: string | undefined = JSON.stringify(raw);
    if (typeof serialized === "string" && Buffer.byteLength(serialized, "utf8") > MAX_EVAL_RESULT_BYTES) {
      return {
        target: adapter.id,
        value: serialized.slice(0, MAX_EVAL_RESULT_BYTES),
        truncated: true,
      };
    }
    return { target: adapter.id, value: raw ?? null, truncated: false };
  }

  private handleAudit(limit = 50): DebugAuditResult {
    return { entries: this.auditRing.slice(-limit) };
  }
}

/** Start the always-on Unix-socket debug daemon for Context.app (skipped in tests or CONTEXT_DEBUG_SOCKET=0). */
export function startContextDebugDaemon(opts: {
  readonly userData: string;
  readonly build?: BuildMeta;
}): ContextDebugDaemon {
  const daemon = new ContextDebugDaemon({
    debugDir: join(opts.userData, "debug"),
    ...(opts.build ? { build: opts.build } : {}),
    onAudit: (entry) => {
      if (entry.method === "eval" || !entry.ok) {
        recordBreadcrumb(
          "debug",
          `${entry.method}${entry.target ? `(${entry.target})` : ""} ${entry.ok ? "ok" : (entry.errorCode ?? "err")} ${String(entry.durationMs)}ms`,
        );
      }
    },
  });
  daemon.attachElectronDiagnostics();
  void daemon.start().catch((e: unknown) => {
    console.warn("[debug-daemon] failed to start:", e instanceof Error ? e.message : e);
  });
  return daemon;
}
