import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEBUG_PROTOCOL_VERSION,
  parseDebugRequest,
  parseDebugResponse,
  type DebugLogLevel,
  type DebugResponseEnvelope,
} from "$shared/debug-protocol";
import { ContextDebugDaemon, isAllowedShellUrl, type DebugShellAdapter } from "./debug-daemon";

function makeTempDebugDir(label: string): string {
  const leaf = `${label.slice(0, 6)}-${Math.random().toString(36).slice(2, 8)}`;
  const candidates = [process.env.TMPDIR, join(homedir(), ".cache/tmp"), "/tmp"].filter((p): p is string => Boolean(p));
  const root =
    candidates.find((p) => Buffer.byteLength(join(p, "ctx-dbg", leaf, "daemon.sock"), "utf8") < 98) ?? "/tmp";
  const dir = join(root, "ctx-dbg", leaf);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function createFakeShell(opts: {
  id: string;
  webContentsId: number;
  role: string;
  url?: string;
  title?: string;
  isPrivate?: boolean | "throw";
  evalResult?: (code: string) => unknown;
}): DebugShellAdapter & {
  emitConsole: (level: DebugLogLevel, message: string, where?: string) => void;
  setPrivate: (value: boolean | "throw") => void;
  destroy: () => void;
} {
  let destroyed = false;
  let priv: boolean | "throw" = opts.isPrivate ?? false;
  const consoleCbs = new Set<
    (entry: { readonly level: DebugLogLevel; readonly message: string; readonly where?: string }) => void
  >();
  const destroyCbs = new Set<() => void>();

  return {
    id: opts.id,
    webContentsId: opts.webContentsId,
    role: opts.role,
    isDestroyed: () => destroyed,
    getURL: () => opts.url ?? "app://sidebar/index.html#context",
    getTitle: () => opts.title ?? "Context",
    isVisible: () => true,
    isFocused: () => true,
    getBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }),
    executeJavaScript: async (code: string) => {
      if (code.includes("hasAttribute('data-private')")) {
        if (priv === "throw") throw new Error("renderer wedged");
        return priv;
      }
      if (opts.evalResult) return await opts.evalResult(code);
      return { echoed: code.slice(0, 32) };
    },
    capturePng: () =>
      Promise.resolve({
        width: 1200,
        height: 800,
        base64: Buffer.from("fake-png-bytes").toString("base64"),
      }),
    onConsole: (cb) => {
      consoleCbs.add(cb);
      return () => consoleCbs.delete(cb);
    },
    onDestroyed: (cb) => {
      destroyCbs.add(cb);
      return () => destroyCbs.delete(cb);
    },
    emitConsole: (level, message, where) => {
      for (const cb of consoleCbs) cb({ level, message, ...(where ? { where } : {}) });
    },
    setPrivate: (v) => {
      priv = v;
    },
    destroy: () => {
      destroyed = true;
      for (const cb of destroyCbs) cb();
    },
  };
}

function sendRaw(socketPath: string, payload: unknown): Promise<DebugResponseEnvelope> {
  return new Promise((resolve, reject) => {
    const sock = createConnection(socketPath);
    sock.setEncoding("utf8");
    let buf = "";
    sock.once("error", reject);
    sock.on("data", (chunk: string) => {
      buf += chunk;
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      const line = buf.slice(0, nl);
      sock.end();
      const parsed = parseDebugResponse(JSON.parse(line) as unknown);
      if (!parsed) reject(new Error(`invalid daemon response: ${line}`));
      else resolve(parsed);
    });
    sock.once("connect", () => {
      sock.write(`${JSON.stringify(payload)}\n`);
    });
  });
}

describe("debug-protocol & ContextDebugDaemon", () => {
  const dirsToClean: string[] = [];
  const daemonsToStop: ContextDebugDaemon[] = [];

  afterEach(async () => {
    for (const d of daemonsToStop.splice(0)) await d.stop();
    for (const dir of dirsToClean.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("validates wire requests strictly and rejects invalid shapes", () => {
    expect(parseDebugRequest(null).ok).toBe(false);
    expect(parseDebugRequest({ v: 2, id: "1", token: "abc", method: "ping" }).ok).toBe(false);
    expect(parseDebugRequest({ v: 1, id: "1", token: "abc", method: "shell_exec" }).ok).toBe(false);
    expect(parseDebugRequest({ v: 1, id: "1", token: "abc", method: "layout", params: {} }).ok).toBe(false);
    expect(parseDebugRequest({ v: 1, id: "1", token: "abc", method: "eval", params: { expression: "   " } }).ok).toBe(
      false,
    );
    const valid = parseDebugRequest({
      v: DEBUG_PROTOCOL_VERSION,
      id: "req-1",
      token: "tok",
      method: "layout",
      params: { selector: "[data-sidebar-row]", measureGaps: true },
    });
    expect(valid.ok).toBe(true);
  });

  it("restricts shell URLs strictly to app://sidebar and dev loopback", () => {
    expect(isAllowedShellUrl("app://sidebar/index.html#context")).toBe(true);
    expect(isAllowedShellUrl("http://127.0.0.1:5173/")).toBe(true);
    expect(isAllowedShellUrl("http://localhost:5173/#context")).toBe(true);
    expect(isAllowedShellUrl("https://mail.google.com/")).toBe(false);
    expect(isAllowedShellUrl("https://127.0.0.1:5173/")).toBe(false);
    expect(isAllowedShellUrl("file:///etc/passwd")).toBe(false);
    expect(isAllowedShellUrl("javascript:alert(1)")).toBe(false);
  });

  it("enforces 0700/0600 permissions, per-boot bearer token auth, and clean shutdown", async () => {
    const dir = makeTempDebugDir("perms");
    dirsToClean.push(dir);
    const daemon = new ContextDebugDaemon({
      debugDir: dir,
      getDiag: () => ({ breadcrumbs: [], recentProblems: [] }),
    });
    daemonsToStop.push(daemon);
    await daemon.start();

    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(daemon.socketPath).mode & 0o777).toBe(0o600);
    expect(statSync(daemon.tokenPath).mode & 0o777).toBe(0o600);

    const token = readFileSync(daemon.tokenPath, "utf8").trim();
    expect(token).toMatch(/^[0-9a-f]{64}$/);

    // Missing or wrong token rejected.
    const badAuth = await sendRaw(daemon.socketPath, {
      v: 1,
      id: "1",
      token: "0".repeat(64),
      method: "ping",
      params: {},
    });
    expect(badAuth.ok).toBe(false);
    if (!badAuth.ok) expect(badAuth.error.code).toBe("UNAUTHORIZED");

    // Valid token succeeds.
    const okPing = await sendRaw(daemon.socketPath, {
      v: 1,
      id: "2",
      token,
      method: "ping",
      params: {},
    });
    expect(okPing.ok).toBe(true);

    // Clean stop removes socket and token.
    await daemon.stop();
    expect(existsSync(daemon.socketPath)).toBe(false);
    expect(existsSync(daemon.tokenPath)).toBe(false);
  });

  it("refuses to overwrite a non-socket file at daemon.sock", async () => {
    const dir = makeTempDebugDir("nonsock");
    dirsToClean.push(dir);
    chmodSync(dir, 0o700);
    writeFileSync(join(dir, "daemon.sock"), "not a socket", "utf8");
    const daemon = new ContextDebugDaemon({
      debugDir: dir,
      getDiag: () => ({ breadcrumbs: [], recentProblems: [] }),
    });
    daemonsToStop.push(daemon);
    await expect(daemon.start()).rejects.toThrow(/non-socket/i);
  });

  it("enforces fail-closed data-private blocking, target URL isolation, console ring, and audit log", async () => {
    const dir = makeTempDebugDir("privacy");
    dirsToClean.push(dir);
    const daemon = new ContextDebugDaemon({
      debugDir: dir,
      getDiag: () => ({
        breadcrumbs: [{ at: "2026-12-12T00:00:00Z", cat: "lifecycle", msg: "boot" }],
        recentProblems: [],
      }),
    });
    daemonsToStop.push(daemon);

    const contextShell = createFakeShell({
      id: "context:1",
      webContentsId: 1,
      role: "context",
      evalResult: (code) => {
        if (code.includes("__result")) return { answer: 42 };
        if (code.includes("window.__contextDebug")) {
          return {
            url: "app://sidebar/#context",
            title: "Context",
            documentAttrs: {},
            activeElement: null,
            appState: { activeTask: "t1" },
          };
        }
        return { selector: ".row", matched: 1, truncated: false, activeElement: null, nodes: [] };
      },
    });
    const browserTabImpostor = createFakeShell({
      id: "tab:99",
      webContentsId: 99,
      role: "tab",
      url: "https://mail.google.com/mail/u/0/#inbox",
    });

    daemon.registerTarget(contextShell);
    daemon.registerTarget(browserTabImpostor);
    await daemon.start();
    const token = readFileSync(daemon.tokenPath, "utf8").trim();

    // Browser tab URL is hidden from targets list and blocked if addressed directly.
    const targetsRes = await sendRaw(daemon.socketPath, { v: 1, id: "t1", token, method: "targets", params: {} });
    expect(targetsRes.ok).toBe(true);
    if (targetsRes.ok) {
      const list = (targetsRes.result as { targets: { id: string }[] }).targets;
      expect(list.map((t) => t.id)).toEqual(["context:1"]);
    }
    const tabEval = await sendRaw(daemon.socketPath, {
      v: 1,
      id: "t2",
      token,
      method: "eval",
      params: { target: "tab:99", expression: "document.cookie" },
    });
    expect(tabEval.ok).toBe(false);
    if (!tabEval.ok) expect(tabEval.error.code).toBe("FORBIDDEN_TARGET");

    // Console ring captures entries from before any client attached.
    contextShell.emitConsole("warn", "hydrating thread slow", "t3.ts:12");
    contextShell.emitConsole("error", "websocket dropped", "t3.ts:88");
    const logs = await sendRaw(daemon.socketPath, {
      v: 1,
      id: "c1",
      token,
      method: "console",
      params: { target: "context", level: "error" },
    });
    expect(logs.ok).toBe(true);
    if (logs.ok) {
      const entries = (logs.result as { entries: { message: string }[] }).entries;
      expect(entries.map((e) => e.message)).toEqual(["websocket dropped"]);
    }

    // Eval and screenshot succeed while non-private.
    const okEval = await sendRaw(daemon.socketPath, {
      v: 1,
      id: "e1",
      token,
      method: "eval",
      params: { target: "context", expression: "40 + 2" },
    });
    expect(okEval.ok).toBe(true);
    if (okEval.ok) expect((okEval.result as { value: unknown }).value).toEqual({ answer: 42 });

    const okShot = await sendRaw(daemon.socketPath, {
      v: 1,
      id: "s1",
      token,
      method: "screenshot",
      params: { target: "context" },
    });
    expect(okShot.ok).toBe(true);

    // Flip to private mode: dom, layout, state, screenshot, eval, and targeted console all refuse.
    contextShell.setPrivate(true);
    for (const [method, params] of [
      ["dom", { target: "context", selector: "div" }],
      ["layout", { target: "context", selector: "div" }],
      ["state", { target: "context" }],
      ["screenshot", { target: "context" }],
      ["eval", { target: "context", expression: "1+1" }],
      ["console", { target: "context" }],
    ] as const) {
      const res = await sendRaw(daemon.socketPath, { v: 1, id: `priv-${method}`, token, method, params });
      expect(res.ok, `${method} must refuse in private mode`).toBe(false);
      if (!res.ok) expect(res.error.code).toBe("PRIVATE_MODE_ACTIVE");
    }

    // Global console redacts entries belonging to private targets instead of leaking them.
    const globalLogs = await sendRaw(daemon.socketPath, { v: 1, id: "c2", token, method: "console", params: {} });
    expect(globalLogs.ok).toBe(true);
    if (globalLogs.ok) {
      const r = globalLogs.result as { entries: unknown[]; redactedCount: number };
      expect(r.entries).toEqual([]);
      expect(r.redactedCount).toBe(2);
    }

    // Fail-closed: if privacy check throws, refuse with PRIVATE_MODE_ACTIVE.
    contextShell.setPrivate("throw");
    const failClosed = await sendRaw(daemon.socketPath, {
      v: 1,
      id: "fc1",
      token,
      method: "state",
      params: { target: "context" },
    });
    expect(failClosed.ok).toBe(false);
    if (!failClosed.ok) expect(failClosed.error.code).toBe("PRIVATE_MODE_ACTIVE");

    // Audit log recorded every call.
    const audit = await sendRaw(daemon.socketPath, { v: 1, id: "a1", token, method: "audit", params: { limit: 20 } });
    expect(audit.ok).toBe(true);
    if (audit.ok) {
      const entries = (audit.result as { entries: { method: string; ok: boolean }[] }).entries;
      expect(entries.length).toBeGreaterThanOrEqual(8);
    }
  });
});
