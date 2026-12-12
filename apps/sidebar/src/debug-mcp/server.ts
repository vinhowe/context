// Zero-dependency MCP stdio server exposing Context.app's Unix-socket debug daemon to any agent session.
// Strictly follows JSON-RPC 2.0 over newline-delimited stdio; never writes non-protocol bytes to stdout.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Readable, Writable } from "node:stream";
import type { DebugLogLevel, DebugScreenshotResult } from "$shared/debug-protocol";
import { DebugClientError, type ContextDebugClient } from "./client";

const SERVER_INFO = {
  name: "context-debug",
  version: "1.0.0",
} as const;

const SUPPORTED_PROTOCOL_VERSIONS = new Set(["2024-11-05", "2025-03-26", "2025-06-18"]);
const DEFAULT_PROTOCOL_VERSION = "2024-11-05";

interface McpToolDef {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly annotations?: {
    readonly readOnlyHint?: boolean;
    readonly destructiveHint?: boolean;
    readonly openWorldHint?: boolean;
  };
}

const TOOLS: readonly McpToolDef[] = [
  {
    name: "context_ping",
    description:
      "Check if Context.app's always-on Unix-socket debug daemon is reachable and return PID, uptime, build commit/branch/dirty, and live shell count.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "context_targets",
    description:
      "List Context.app shell windows (context, sidebar, writing, task-manager, popout). Embedded user browser tabs are structurally excluded.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "context_console",
    description:
      "Read Context.app's always-on console & diagnostic log ring buffer (captured from boot, even before attaching). Entries from private targets are automatically redacted.",
    inputSchema: {
      type: "object",
      properties: {
        target: { type: "string", description: "Optional shell role or id (e.g. 'context', 'sidebar')." },
        level: { type: "string", enum: ["debug", "info", "warn", "error"], description: "Minimum severity level." },
        sinceMs: {
          type: "integer",
          minimum: 0,
          description: "Only return entries at or after this Unix ms timestamp.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 500,
          description: "Maximum number of newest entries (default 100).",
        },
        search: { type: "string", description: "Case-insensitive substring filter on message text." },
        includeMain: {
          type: "boolean",
          description: "Include main-process diagnostic logs (default true when target omitted).",
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "context_diag",
    description:
      "Read main-process build metadata, lifecycle breadcrumbs (last 40), and recent diagnostic errors/warnings.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "context_state",
    description:
      "Inspect live structured state of a Context shell: active task, visible/focused panes, T3 machines, active thread summaries, activeElement focus, and recent breadcrumbs. Refused if <html data-private> is set.",
    inputSchema: {
      type: "object",
      properties: {
        target: { type: "string", description: "Shell role or id (default: 'context', then 'sidebar')." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "context_dom",
    description:
      "Read-only DOM inspector for a Context shell. Returns tag, id, classes, role, aria-label, data-* attributes, truncated text, rect, visibility, focus, and optional computed styles. Refused in private mode.",
    inputSchema: {
      type: "object",
      properties: {
        target: { type: "string", description: "Shell role or id (default: 'context')." },
        selector: { type: "string", description: "CSS selector to query. Omit to inspect document.activeElement." },
        limit: { type: "integer", minimum: 1, maximum: 120, description: "Maximum nodes returned (default 40)." },
        includeStyles: { type: "boolean", description: "Include key computed CSS properties per node." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "context_layout",
    description:
      "Measure exact bounding boxes, computed typography/padding/borders, clipping, and optional adjacent-element vertical gaps for elements matching a CSS selector. Ideal for verifying sidebar alignment, hover shifts, and rail continuity. Refused in private mode.",
    inputSchema: {
      type: "object",
      properties: {
        target: { type: "string", description: "Shell role or id (default: 'context')." },
        selector: {
          type: "string",
          description: "Required CSS selector (e.g. '[data-sidebar-row]', '.surface-indent-rail').",
        },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "Maximum elements measured (default 60)." },
        measureGaps: {
          type: "boolean",
          description: "Compute vertical gap and horizontal offset between consecutive matched nodes.",
        },
      },
      required: ["selector"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "context_screenshot",
    description:
      "Capture a PNG screenshot of a Context shell window (without touching embedded browser tabs). Refused in private mode.",
    inputSchema: {
      type: "object",
      properties: {
        target: { type: "string", description: "Shell role or id (default: 'context')." },
        colorScheme: {
          type: "string",
          enum: ["light", "dark"],
          description: "Optional prefers-color-scheme override during capture.",
        },
        fullPage: { type: "boolean", description: "Capture beyond viewport via CDP Page.captureScreenshot." },
        savePath: { type: "string", description: "Optional local file path to also save the PNG bytes." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "context_eval",
    description:
      "Evaluate a JavaScript expression inside a Context app shell (promises awaited, JSON-safe result capped at 256 KiB, max 10s timeout). Never runs on embedded browser tabs and strictly refused in private mode. Audited in main process.",
    inputSchema: {
      type: "object",
      properties: {
        target: { type: "string", description: "Shell role or id (default: 'context')." },
        expression: { type: "string", description: "JavaScript expression to evaluate inside the shell renderer." },
        timeoutMs: {
          type: "integer",
          minimum: 100,
          maximum: 10_000,
          description: "Timeout in ms (default 5000, max 10000).",
        },
      },
      required: ["expression"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "context_audit",
    description: "Inspect the debug daemon's in-memory audit ring of recent requests, durations, and error codes.",
    inputSchema: {
      type: "object",
      properties: {
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 200,
          description: "Maximum audit entries to return (default 50).",
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
];

type JsonRpcId = string | number | null;

interface JsonRpcRequest {
  readonly jsonrpc?: unknown;
  readonly id?: unknown;
  readonly method?: unknown;
  readonly params?: unknown;
}

type McpContentBlock =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image"; readonly data: string; readonly mimeType: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asOptStr(obj: Record<string, unknown>, key: string): string | undefined {
  const val = obj[key];
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : undefined;
}

function asOptInt(obj: Record<string, unknown>, key: string): number | undefined {
  const val = obj[key];
  return typeof val === "number" && Number.isInteger(val) ? val : undefined;
}

function asOptBool(obj: Record<string, unknown>, key: string): boolean | undefined {
  const val = obj[key];
  return typeof val === "boolean" ? val : undefined;
}

export class ContextDebugMcpServer {
  private readonly client: ContextDebugClient;

  constructor(client: ContextDebugClient) {
    this.client = client;
  }

  /** Handle one parsed JSON-RPC 2.0 message; returns a response object or `null` for notifications. */
  async handleMessage(raw: unknown): Promise<Record<string, unknown> | null> {
    if (!isRecord(raw)) {
      return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } };
    }
    const msg = raw as JsonRpcRequest;
    const hasId = typeof msg.id === "string" || typeof msg.id === "number" || msg.id === null;
    const id: JsonRpcId = typeof msg.id === "string" || typeof msg.id === "number" ? msg.id : null;
    const method = typeof msg.method === "string" ? msg.method : "";

    // Notifications (no id) require no response.
    if (!hasId) return null;

    if (!method) {
      return { jsonrpc: "2.0", id, error: { code: -32600, message: "Missing method" } };
    }

    if (method === "initialize") {
      const reqVer =
        isRecord(msg.params) && typeof msg.params.protocolVersion === "string" ? msg.params.protocolVersion : "";
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(reqVer) ? reqVer : DEFAULT_PROTOCOL_VERSION;
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      };
    }

    if (method === "ping") {
      return { jsonrpc: "2.0", id, result: {} };
    }

    if (method === "tools/list") {
      return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
    }

    if (method === "tools/call") {
      if (!isRecord(msg.params) || typeof msg.params.name !== "string") {
        return { jsonrpc: "2.0", id, error: { code: -32602, message: "tools/call requires params.name" } };
      }
      const args = isRecord(msg.params.arguments) ? msg.params.arguments : {};
      const toolResult = await this.callTool(msg.params.name, args);
      return { jsonrpc: "2.0", id, result: toolResult };
    }

    return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
  }

  private async callTool(
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ readonly content: readonly McpContentBlock[]; readonly isError?: boolean }> {
    try {
      switch (name) {
        case "context_ping": {
          const res = await this.client.call("ping", {});
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "context_targets": {
          const res = await this.client.call("targets", {});
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "context_console": {
          const level = asOptStr(args, "level") as DebugLogLevel | undefined;
          const res = await this.client.call("console", {
            target: asOptStr(args, "target"),
            level,
            sinceMs: asOptInt(args, "sinceMs"),
            limit: asOptInt(args, "limit"),
            search: asOptStr(args, "search"),
            includeMain: asOptBool(args, "includeMain"),
          });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "context_diag": {
          const res = await this.client.call("diag", {});
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "context_state": {
          const res = await this.client.call("state", { target: asOptStr(args, "target") });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "context_dom": {
          const res = await this.client.call("dom", {
            target: asOptStr(args, "target"),
            selector: asOptStr(args, "selector"),
            limit: asOptInt(args, "limit"),
            includeStyles: asOptBool(args, "includeStyles"),
          });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "context_layout": {
          const selector = asOptStr(args, "selector");
          if (!selector) {
            return {
              isError: true,
              content: [{ type: "text", text: "context_layout requires a non-empty 'selector' argument." }],
            };
          }
          const res = await this.client.call("layout", {
            target: asOptStr(args, "target"),
            selector,
            limit: asOptInt(args, "limit"),
            measureGaps: asOptBool(args, "measureGaps"),
          });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "context_screenshot": {
          const colorScheme = asOptStr(args, "colorScheme");
          const savePath = asOptStr(args, "savePath");
          const shot = (await this.client.call("screenshot", {
            target: asOptStr(args, "target"),
            colorScheme: colorScheme === "light" || colorScheme === "dark" ? colorScheme : undefined,
            fullPage: asOptBool(args, "fullPage"),
          })) as DebugScreenshotResult;
          if (savePath) {
            mkdirSync(dirname(savePath), { recursive: true });
            writeFileSync(savePath, Buffer.from(shot.base64, "base64"));
          }
          const meta = {
            target: shot.target,
            width: shot.width,
            height: shot.height,
            ...(savePath ? { savedTo: savePath } : {}),
          };
          return {
            content: [
              { type: "text", text: JSON.stringify(meta, null, 2) },
              { type: "image", data: shot.base64, mimeType: shot.mimeType },
            ],
          };
        }
        case "context_eval": {
          const expression = typeof args.expression === "string" ? args.expression : "";
          if (!expression.trim()) {
            return {
              isError: true,
              content: [{ type: "text", text: "context_eval requires a non-empty 'expression' string." }],
            };
          }
          const res = await this.client.call("eval", {
            target: asOptStr(args, "target"),
            expression,
            timeoutMs: asOptInt(args, "timeoutMs"),
          });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        case "context_audit": {
          const res = await this.client.call("audit", { limit: asOptInt(args, "limit") });
          return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        default:
          return { isError: true, content: [{ type: "text", text: `Unknown tool: ${name}` }] };
      }
    } catch (e) {
      const text =
        e instanceof DebugClientError ? `[${e.code}] ${e.message}` : e instanceof Error ? e.message : String(e);
      return { isError: true, content: [{ type: "text", text }] };
    }
  }

  /** Attach newline-delimited JSON-RPC stdio streams until stdin closes. */
  serveStdio(input: Readable, output: Writable): Promise<void> {
    return new Promise((resolve) => {
      let buf = "";
      let pending = Promise.resolve();
      input.setEncoding("utf8");

      const processLine = (line: string) => {
        pending = pending.then(async () => {
          let parsed: unknown;
          try {
            parsed = JSON.parse(line) as unknown;
          } catch {
            output.write(
              `${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })}\n`,
            );
            return;
          }
          const reply = await this.handleMessage(parsed);
          if (reply !== null) {
            output.write(`${JSON.stringify(reply)}\n`);
          }
        });
      };

      input.on("data", (chunk: string) => {
        buf += chunk;
        let nl = buf.indexOf("\n");
        while (nl >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (line.length > 0) processLine(line);
          nl = buf.indexOf("\n");
        }
      });

      const done = () => {
        void pending.finally(() => {
          this.client.close();
          resolve();
        });
      };
      input.once("end", done);
      input.once("close", done);
    });
  }
}
