import { WebSocketServer, WebSocket } from "ws";
import { PROTOCOL_VERSION } from "@note-agent/shared";
import type { ClientMessage, ServerMessage } from "@note-agent/shared";
import { config } from "./config.js";
import { Engine } from "./engine.js";
import { createScheduler } from "./scheduler/factory.js";
import { EmailPoller } from "./email/poller.js";

const clients = new Set<WebSocket>();

function broadcast(msg: ServerMessage): void {
  const data = JSON.stringify(msg);
  for (const ws of clients) {
    if (ws.readyState === WebSocket.OPEN) ws.send(data);
  }
}

const engine = new Engine(broadcast);

async function main(): Promise<void> {
  await engine.init();

  const wss = new WebSocketServer({ port: config.port });
  console.log(`[note-agent] server listening on ws://0.0.0.0:${config.port}`);
  console.log(`[note-agent] vault: ${config.vaultDir}`);
  console.log(`[note-agent] codex home: ${config.codexHome}`);

  // Opt-in for now: the tick loop that fires `wake:` specs. Off unless requested.
  if (process.env.NOTE_AGENT_SCHEDULER) {
    const tickMs = Number(process.env.NOTE_AGENT_TICK_MS ?? 30000);
    createScheduler(engine, tickMs).start();
    console.log(`[note-agent] scheduler: ON (tick ${tickMs}ms)`);
  }

  // Opt-in: drain inbound email from Cloudflare KV and route each message like bar input.
  if (process.env.NOTE_AGENT_EMAIL) {
    void new EmailPoller(engine).start();
  }

  wss.on("connection", (ws) => {
    clients.add(ws);
    send(ws, { type: "hello", protocol: PROTOCOL_VERSION });
    send(ws, { type: "runs.list", runs: engine.listRuns() });

    ws.on("message", async (raw) => {
      let msg: any;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      // Tool calls from the MCP bridge (internal), not overlay client messages.
      if (msg.type === "tool_call") {
        const result = await engine
          .handleToolCall(msg.runId, msg.tool, msg.args)
          .catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "tool_result", id: msg.id, ok: result.ok, error: result.error }));
        }
        return;
      }
      try {
        await handle(msg as ClientMessage);
      } catch (err) {
        console.error("[note-agent] handler error", err);
      }
    });

    ws.on("close", () => clients.delete(ws));
    ws.on("error", () => clients.delete(ws));
  });
}

async function handle(msg: ClientMessage): Promise<void> {
  switch (msg.type) {
    case "hello":
      return;
    case "submit":
      await engine.submit(msg.target ?? { kind: "today" }, msg.text, msg.images);
      return;
    case "followUp":
      await engine.followUp(msg.runId, msg.text);
      return;
    case "confirmAction":
      await engine.confirmAction(msg.runId);
      return;
    case "retry":
      await engine.retry(msg.runId, msg.feedback);
      return;
    case "revert":
      await engine.revert(msg.runId);
      return;
    case "cancel":
      engine.cancel(msg.runId);
      return;
    case "listRuns":
      broadcast({ type: "runs.list", runs: engine.listRuns(msg.limit) });
      return;
  }
}

function send(ws: WebSocket, msg: ServerMessage): void {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

main().catch((err) => {
  console.error("[note-agent] fatal", err);
  process.exit(1);
});
