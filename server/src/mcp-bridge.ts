// MCP stdio server that Codex connects to for structured tool calls. Each tool call is
// forwarded to the main server over WebSocket, tagged with this run's id (RUN_ID env),
// which the engine applies to that run. Replaces the whole marker-parsing layer: a tool
// call is unambiguously an action; its arguments are just data.
//
// IMPORTANT: stdout is the MCP JSON-RPC channel — never write to it. Logs go to stderr.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { WebSocket } from "ws";
import { computeWake } from "./wake-compute.js";
import { randomPick, logDraw } from "./random-pick.js";
import { config } from "./config.js";
import { errorMessage, frameText, isRecord, str } from "./narrow.js";

const RUN_ID = process.env.RUN_ID ?? "";
const SERVER_URL = process.env.NOTE_AGENT_SERVER ?? "ws://127.0.0.1:9310";

// ---- persistent link to the main server ---------------------------------

let ws: WebSocket | null = null;
let nextId = 1;
const pending = new Map<number, (r: { ok: boolean; error?: string }) => void>();

/** The server's answer to one forwarded call (index.ts), trusted as it writes it. */
interface ToolResult {
  type: "tool_result";
  id: number;
  ok: boolean;
  error?: string;
}
const isToolResult = (m: unknown): m is ToolResult => isRecord(m) && m.type === "tool_result";

function connect(): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const sock = new WebSocket(SERVER_URL);
    sock.on("open", () => resolve(sock));
    sock.on("error", (e) => reject(e));
    sock.on("message", (raw) => {
      let m: unknown;
      try {
        m = JSON.parse(frameText(raw));
      } catch {
        return;
      }
      if (!isToolResult(m)) return;
      const settle = pending.get(m.id);
      if (!settle) return;
      settle({ ok: m.ok, error: m.error });
      pending.delete(m.id);
    });
    sock.on("close", () => {
      ws = null;
    });
  });
}

async function forward(tool: string, args: Record<string, unknown>): Promise<{ ok: boolean; error?: string }> {
  if (ws?.readyState !== WebSocket.OPEN) {
    try {
      ws = await connect();
    } catch (e) {
      return { ok: false, error: `no server: ${errorMessage(e)}` };
    }
  }
  const sock = ws;
  const id = nextId++;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    sock.send(JSON.stringify({ type: "tool_call", runId: RUN_ID, id, tool, args }));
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
    description: "Propose creating a new note. I confirm before it is created — do not create the file yourself.",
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
    description: "Propose moving a note to a different folder (keep the same filename). I confirm before it moves.",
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
  {
    name: "wrap_up",
    description:
      "Call this LAST, on every turn, after any edits: a one-line recap (under 100 chars) of what you did or answered, written for a FUTURE run that will see only this line — e.g. 'Added milk to shopping list.md under ## Inbox' or 'Answered: 3 todos open, none due today'. Not a message to me; I already see your reply.",
    inputSchema: {
      type: "object",
      properties: {
        summary: { type: "string", description: "One line. What changed, or what was answered/decided." },
      },
      required: ["summary"],
    },
  },
  {
    name: "random_pick",
    description:
      "Draw uniformly at random from a list of candidates (e.g. assigning an experiment condition). ALWAYS use this instead of picking 'randomly' yourself — you have sequence biases and your picks can't be audited. Every draw is logged.",
    inputSchema: {
      type: "object",
      properties: {
        candidates: {
          type: "array",
          items: { type: "string" },
          description: "The options to draw from (at least 2).",
        },
        reason: {
          type: "string",
          description:
            "What this draw decides (e.g. 'social-evenings experiment, Thu 2026-07-23'). Goes in the audit log.",
        },
      },
      required: ["candidates"],
    },
  },
  {
    name: "propose_intake",
    description:
      "Draft an intake proposal for approval (used by settle runs). The intent is ONE imperative line precise enough to apply later against changed files. Nothing happens until I approve it in the overlay.",
    inputSchema: {
      type: "object",
      properties: {
        intent: {
          type: "string",
          description: 'e.g. `add "milk" to shopping list.md under ## Inbox`',
        },
        source: { type: "string", description: "Vault-relative note the item came from." },
      },
      required: ["intent"],
    },
  },
  {
    name: "compute_wake",
    description:
      "Compute an exact `wake:` timestamp (UTC ISO). ALWAYS use this instead of computing a date/time yourself or with `date` — it gets timezones and DST right. Give ONE of: offset, time, weekday, or datetime.",
    inputSchema: {
      type: "object",
      properties: {
        offset: {
          type: "string",
          description:
            'Relative from now, e.g. "10 minutes", "3 days", "1 week 2 days". Combine with `time` to snap to a time of day.',
        },
        time: {
          type: "string",
          description:
            'Local time "HH:MM". Alone = next occurrence today-or-tomorrow. With `offset` = that time on the offset date. With `weekday` = that time on the weekday.',
        },
        weekday: {
          type: "string",
          description:
            'Next occurrence of this weekday, strictly future, e.g. "sunday". Defaults time to 09:00 if `time` omitted.',
        },
        datetime: {
          type: "string",
          description: 'Explicit local wall-clock "YYYY-MM-DD HH:MM".',
        },
        tz: {
          type: "string",
          description: `IANA timezone; defaults to ${config.timezone}.`,
        },
      },
    },
  },
];

// The low-level server under McpServer: tools here are plain JSON Schema, served by hand.
const server = new McpServer({ name: "note-agent", version: "0.1.0" }, { capabilities: { tools: {} } }).server;

// wrap_up is opt-in (NOTE_AGENT_WRAP_UP=1, passed through by the runner) so the deterministic
// recency window can be judged before any self-report enters it.
const EXPOSED = config.wrapUp ? TOOLS : TOOLS.filter((t) => t.name !== "wrap_up");

server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: EXPOSED }));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args } = req.params;
  // Pure tools compute locally in the bridge and return their value — no engine round-trip,
  // no vault side effect. compute_wake returns the timestamp; the run writes it into the note.
  if (name === "random_pick") {
    try {
      const draw = randomPick(args?.candidates);
      await logDraw(RUN_ID, str(args?.reason), draw);
      return { content: [{ type: "text", text: draw.pick }] };
    } catch (e) {
      return { content: [{ type: "text", text: `error: ${errorMessage(e)}` }], isError: true };
    }
  }
  if (name === "compute_wake") {
    try {
      const iso = computeWake(args ?? {}, Date.now(), config.timezone);
      return { content: [{ type: "text", text: iso }] };
    } catch (e) {
      return { content: [{ type: "text", text: `error: ${errorMessage(e)}` }], isError: true };
    }
  }
  const r = await forward(name, args ?? {});
  return { content: [{ type: "text", text: r.ok ? "ok" : `error: ${r.error}` }], isError: !r.ok };
});

await server.connect(new StdioServerTransport());
console.error(`[mcp-bridge] up for run ${RUN_ID}`);
