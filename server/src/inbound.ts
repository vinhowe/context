// Frames arriving on the server's WebSocket: overlay client messages (the shared protocol), plus
// two internal kinds that never join it: tool calls relayed by the MCP bridge, and widget reads
// and writes. Only `type` is checked here; each sender is one of our own clients, and the
// handlers read their fields as those clients write them.
import type { RawData } from "ws";
import type { ClientMessage, DocumentRequest } from "@note-agent/shared";
import type { Block } from "./widgets/time-block.js";
import { frameText, isRecord } from "./narrow.js";

/** A run's tool call, from the MCP bridge (mcp-bridge.ts); answered with `tool_result`. */
interface ToolCallFrame {
  type: "tool_call";
  id: number;
  runId: string;
  tool: string;
  args: unknown;
}
/** A widget surface reading its note's rows, or writing one row (`base` = what its get saw). */
type WidgetFrame =
  | { type: "widget.get"; id: unknown; app?: unknown }
  | { type: "widget.put"; id: unknown; app?: unknown; row: Block; base?: { sha: string; row?: Block | null } };
export type InboundFrame = ClientMessage | ToolCallFrame | WidgetFrame;

/** A frame as JSON with a string `type`, or null (not JSON, or nothing any handler would match). */
export function parseFrame(raw: RawData): InboundFrame | null {
  let v: unknown;
  try {
    v = JSON.parse(frameText(raw));
  } catch {
    return null;
  }
  return isFrame(v) ? v : null;
}
const isFrame = (v: unknown): v is InboundFrame => isRecord(v) && typeof v.type === "string";

/** Document API requests, which the DocumentChannel validates and answers on its own. */
export const isDocumentFrame = (m: InboundFrame): m is DocumentRequest => m.type.startsWith("document.");

/** An async listener for an emitter that ignores what listeners return. It runs detached, as an
 *  async listener always did; failures are the listener's own to catch. */
export const detached =
  <A extends unknown[]>(listener: (...args: A) => Promise<void>) =>
  (...args: A): void =>
    void listener(...args);
