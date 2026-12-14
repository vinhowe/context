import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { ContextDebugDaemon, type DebugShellAdapter } from "../main/debug-daemon";
import { ContextDebugClient } from "./client";
import { ContextDebugMcpServer } from "./server";

function makeTempDir(label: string): string {
  const leaf = `${label.slice(0, 6)}-${Math.random().toString(36).slice(2, 8)}`;
  const candidates = [process.env.TMPDIR, join(homedir(), ".cache/tmp"), "/tmp"].filter((p): p is string => Boolean(p));
  const root =
    candidates.find((p) => Buffer.byteLength(join(p, "ctx-mcp", leaf, "daemon.sock"), "utf8") < 98) ?? "/tmp";
  const dir = join(root, "ctx-mcp", leaf);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function makeShell(opts?: { isPrivate?: boolean }): DebugShellAdapter & { setPrivate: (v: boolean) => void } {
  let priv = opts?.isPrivate ?? false;
  return {
    id: "context:7",
    webContentsId: 7,
    role: "context",
    isDestroyed: () => false,
    getURL: () => "app://sidebar/index.html#context",
    getTitle: () => "Context",
    isVisible: () => true,
    isFocused: () => true,
    getBounds: () => ({ x: 10, y: 20, width: 1280, height: 800 }),
    executeJavaScript: (code: string) => {
      if (code.includes("hasAttribute('data-private')")) return Promise.resolve(priv);
      if (code.includes("window.__contextDebug")) {
        return Promise.resolve({
          url: "app://sidebar/index.html#context",
          title: "Context",
          documentAttrs: { class: "dark" },
          activeElement: null,
          appState: { activeTask: { id: "t1", name: "context app" }, counts: { agentThreads: 4 } },
        });
      }
      if (code.includes("__result")) return Promise.resolve({ ok: true, sum: 9 });
      return Promise.resolve({
        selector: "[data-sidebar-row]",
        matched: 2,
        truncated: false,
        viewport: { width: 1280, height: 800, devicePixelRatio: 2 },
        nodes: [],
        gaps: [{ fromIndex: 0, toIndex: 1, verticalGapPx: 0, horizontalOffsetPx: 0 }],
      });
    },
    capturePng: () =>
      Promise.resolve({
        width: 640,
        height: 400,
        base64: Buffer.from("png-demo").toString("base64"),
      }),
    onConsole: () => () => undefined,
    onDestroyed: () => () => undefined,
    setPrivate: (v) => {
      priv = v;
    },
  };
}

describe("ContextDebugMcpServer end-to-end over Unix socket", () => {
  const dirs: string[] = [];
  const daemons: ContextDebugDaemon[] = [];

  afterEach(async () => {
    for (const d of daemons.splice(0)) await d.stop();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("handles MCP initialize, tools/list, and tools/call end-to-end with privacy enforcement", async () => {
    const dir = makeTempDir("e2e");
    dirs.push(dir);
    const daemon = new ContextDebugDaemon({
      debugDir: dir,
      getDiag: () => ({ breadcrumbs: [], recentProblems: [] }),
    });
    daemons.push(daemon);
    const shell = makeShell();
    daemon.registerTarget(shell);
    await daemon.start();

    const client = new ContextDebugClient({ debugDir: dir });
    const server = new ContextDebugMcpServer(client);

    // 1. initialize & notifications/initialized
    const initReply = await server.handleMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } },
    });
    expect(initReply?.result).toMatchObject({
      protocolVersion: "2025-03-26",
      serverInfo: { name: "context-debug" },
    });
    const notifReply = await server.handleMessage({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect(notifReply).toBeNull();

    // 2. tools/list
    const listReply = await server.handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    const tools = (listReply!.result as { tools: { name: string }[] }).tools;
    expect(tools.map((t) => t.name)).toContain("context_state");
    expect(tools.map((t) => t.name)).toContain("context_layout");
    expect(tools.map((t) => t.name)).toContain("context_screenshot");

    // 3. context_state
    const stateReply = await server.handleMessage({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "context_state", arguments: { target: "context" } },
    });
    const stateResult = stateReply?.result as { isError?: boolean; content: { type: string; text?: string }[] };
    expect(stateResult.isError).toBeUndefined();
    const stateJson = JSON.parse(stateResult.content[0]!.text!) as { appState: { activeTask: { name: string } } };
    expect(stateJson.appState.activeTask.name).toBe("context app");

    // 4. context_screenshot returns MCP image block and saves optional PNG file
    const outPng = join(dir, "cap.png");
    const shotReply = await server.handleMessage({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "context_screenshot", arguments: { target: "context", savePath: outPng } },
    });
    const shotResult = shotReply?.result as { content: { type: string; mimeType?: string; data?: string }[] };
    expect(shotResult.content[1]?.type).toBe("image");
    expect(shotResult.content[1]?.mimeType).toBe("image/png");
    expect(existsSync(outPng)).toBe(true);
    expect(readFileSync(outPng, "utf8")).toBe("png-demo");

    // 5. Private mode surfaces clean MCP isError with PRIVATE_MODE_ACTIVE
    shell.setPrivate(true);
    const privReply = await server.handleMessage({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "context_eval", arguments: { target: "context", expression: "1+1" } },
    });
    const privResult = privReply?.result as { isError?: boolean; content: { text?: string }[] };
    expect(privResult.isError).toBe(true);
    expect(privResult.content[0]?.text).toContain("PRIVATE_MODE_ACTIVE");

    client.close();
  });

  it("streams newline-delimited JSON-RPC over stdio cleanly", async () => {
    const dir = makeTempDir("stdio");
    dirs.push(dir);
    const daemon = new ContextDebugDaemon({
      debugDir: dir,
      getDiag: () => ({ breadcrumbs: [], recentProblems: [] }),
    });
    daemons.push(daemon);
    await daemon.start();

    const input = new PassThrough();
    const output = new PassThrough();
    const lines: string[] = [];
    output.setEncoding("utf8");
    output.on("data", (c: string) => {
      for (const l of c.split("\n")) {
        if (l.trim()) lines.push(l);
      }
    });

    const server = new ContextDebugMcpServer(new ContextDebugClient({ debugDir: dir }));
    const serving = server.serveStdio(input, output);
    input.write(`${JSON.stringify({ jsonrpc: "2.0", id: "p1", method: "ping" })}\n`);
    input.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: "p2", method: "tools/call", params: { name: "context_ping", arguments: {} } })}\n`,
    );
    input.end();
    await serving;

    expect(lines).toHaveLength(2);
    const r1 = JSON.parse(lines[0]!) as { id: string; result: unknown };
    const r2 = JSON.parse(lines[1]!) as { id: string; result: { content: { text: string }[] } };
    expect(r1.id).toBe("p1");
    expect(r2.id).toBe("p2");
    expect(JSON.parse(r2.result.content[0]!.text)).toMatchObject({ pid: process.pid });
  });
});
