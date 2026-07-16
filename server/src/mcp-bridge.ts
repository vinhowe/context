// MCP stdio server that Codex connects to for structured tool calls. Each tool call is
// forwarded to the main server over WebSocket, tagged with this run's id (RUN_ID env),
// which the engine applies to that run. Replaces the whole marker-parsing layer: a tool
// call is unambiguously an action; its arguments are just data.
//
// IMPORTANT: stdout is the MCP JSON-RPC channel — never write to it. Logs go to stderr.

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { WebSocket } from "ws";

const RUN_ID = process.env.RUN_ID ?? "";
const SERVER_URL = process.env.NOTE_AGENT_SERVER ?? "ws://127.0.0.1:9310";

// ---- persistent link to the main server ---------------------------------

let ws: WebSocket | null = null;
let nextId = 1;
const pending = new Map<number, (r: { ok: boolean; error?: string }) => void>();

function connect(): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const sock = new WebSocket(SERVER_URL);
    sock.on("open", () => resolve(sock));
    sock.on("error", (e) => reject(e));
    sock.on("message", (raw) => {
      let m: any;
      try {
        m = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (m.type === "tool_result" && pending.has(m.id)) {
        pending.get(m.id)!({ ok: m.ok, error: m.error });
        pending.delete(m.id);
      }
    });
    sock.on("close", () => {
      ws = null;
    });
  });
}

async function forward(tool: string, args: Record<string, unknown>): Promise<{ ok: boolean; error?: string }> {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    try {
      ws = await connect();
    } catch (e: any) {
      return { ok: false, error: `no server: ${e?.message ?? e}` };
    }
  }
  const id = nextId++;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    ws!.send(JSON.stringify({ type: "tool_call", runId: RUN_ID, id, tool, args }));
    setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id);
        resolve({ ok: false, error: "timeout" });
      }
    }, 15_000);
  });
}

// ---- tools --------------------------------------------------------------

const TOOLS = [
  {
    name: "notify",
    description:
      "Send me a notification right now (e.g. a reminder). Use for a message you want me to see immediately.",
    inputSchema: {
      type: "object",
      properties: {
        body: { type: "string", description: "The message to show." },
        suggestions: {
          type: "array",
          items: { type: "string" },
          description: "Optional quick replies I can tap (e.g. ['snooze 10 min','done']).",
        },
        open: {
          type: "string",
          description:
            "Optional vault-relative note path (e.g. 'summaries/2026-W29.md'). If set, clicking the notification opens that note in Obsidian instead of the run's session.",
        },
      },
      required: ["body"],
    },
  },
  {
    name: "open_note",
    description: "Open an existing note in my editor right now. Does not edit anything.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Vault-relative path of the note to open." },
      },
      required: ["path"],
    },
  },
  {
    name: "propose_note",
    description:
      "Propose creating a new note. I confirm before it is created — do not create the file yourself.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Proposed vault-relative path (e.g. 'ideas/foo.md')." },
        title: { type: "string", description: "Short title / first heading for the note." },
      },
      required: ["path", "title"],
    },
  },
  {
    name: "propose_move",
    description:
      "Propose moving a note to a different folder (keep the same filename). I confirm before it moves.",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "Current vault-relative path." },
        to: { type: "string", description: "Destination vault-relative path (same filename)." },
      },
      required: ["from", "to"],
    },
  },
  {
    name: "propose_spec",
    description:
      "Propose a scheduled spec: a note with `wake:` frontmatter whose prose a future run executes (reminders, recurring tasks). I confirm before it is created.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Proposed path, typically under specs/ (e.g. 'specs/breathe.md')." },
        summary: { type: "string", description: "One-line summary of what the spec does." },
        content: {
          type: "string",
          description:
            "The full note: `wake:` frontmatter (computed with the shell) plus prose telling the future run what to do (e.g. call the notify tool).",
        },
      },
      required: ["path", "content"],
    },
  },
];

const server = new Server({ name: "note-agent", version: "0.1.0" }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args } = req.params;
  const r = await forward(name, (args ?? {}) as Record<string, unknown>);
  return { content: [{ type: "text", text: r.ok ? "ok" : `error: ${r.error}` }], isError: !r.ok };
});

await server.connect(new StdioServerTransport());
console.error(`[mcp-bridge] up for run ${RUN_ID}`);
