import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { WebSocketServer, WebSocket } from "ws";
import { PROTOCOL_VERSION } from "@note-agent/shared";
import type { ClientMessage, ServerMessage } from "@note-agent/shared";
import { config } from "./config.js";
import { Engine } from "./engine.js";
import { createScheduler } from "./scheduler/factory.js";
import { EmailPoller } from "./email/poller.js";
import { readBlocks, putBlock } from "./widgets/time-block.js";

const clients = new Set<WebSocket>();

// A notification fired while no overlay was connected (offline / crashed / off the tailnet)
// would otherwise vanish — the run completes and the push reaches no one. Hold undelivered
// notifies (persisted, so a server restart doesn't lose them) and replay them when an overlay
// reconnects, so a brief disconnect never costs you the nudge. Delivery only; whether the
// underlying loop stays open until you ack is the spec's job, not this queue's.
const PENDING_NOTIFIES_PATH = join(config.dataDir, "pending-notifies.json");
let pendingNotifies: ServerMessage[] = loadPendingNotifies();

function loadPendingNotifies(): ServerMessage[] {
  try {
    const arr = JSON.parse(readFileSync(PENDING_NOTIFIES_PATH, "utf8"));
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}
function savePendingNotifies(): void {
  void writeFile(PENDING_NOTIFIES_PATH, JSON.stringify(pendingNotifies)).catch(() => {});
}

function broadcast(msg: ServerMessage): void {
  const data = JSON.stringify(msg);
  let delivered = false;
  for (const ws of clients) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(data);
      delivered = true;
    }
  }
  if (msg.type === "notify" && !delivered) {
    pendingNotifies.push(msg);
    if (pendingNotifies.length > 100) pendingNotifies = pendingNotifies.slice(-100);
    savePendingNotifies();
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
    // A connection only becomes a delivery target once it says `hello`. Overlays do; the
    // internal MCP bridge only ever sends `tool_call`. Without this, the bridge (connected
    // during every run that calls notify) would count as "an overlay is connected" and the
    // offline backlog would never trigger.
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
      // Widget channel: a surface reads/writes its note's data through the lens (server owns
      // the vault — single writer). get returns rows; put applies one row and returns the set.
      if (msg.type === "widget.get" || msg.type === "widget.put") {
        try {
          const rows =
            msg.type === "widget.get" ? await readBlocks() : await putBlock(msg.row);
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "widget.rows", id: msg.id, app: msg.app, rows }));
          }
        } catch (e: any) {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "widget.rows", id: msg.id, error: String(e?.message ?? e), rows: [] }));
          }
        }
        return;
      }
      if (msg.type === "hello") {
        clients.add(ws);
        send(ws, { type: "hello", protocol: PROTOCOL_VERSION });
        send(ws, { type: "runs.list", runs: engine.listRuns() });
        // Replay notifications that fired while no overlay was connected, then clear them.
        if (pendingNotifies.length) {
          for (const m of pendingNotifies) send(ws, m);
          console.log(`[note-agent] replayed ${pendingNotifies.length} missed notification(s)`);
          pendingNotifies = [];
          savePendingNotifies();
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
