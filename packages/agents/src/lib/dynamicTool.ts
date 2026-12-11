/**
 * Presentation, classification, and detail extraction for `dynamic_tool` transcript items,
 * delegating to upstream T3 helpers so labels and args/output formatting match T3 proper.
 */
import { toolCallLines, turnItemHasDetail, turnItemOutputText } from "@t3tools/client-runtime/work-log/item-detail";
import { resolveT3McpToolDefinition, type T3McpToolDefinition } from "@t3tools/shared/t3McpToolPresentation";
import {
  classifyToolActivity,
  collectToolFilePaths,
  dynamicToolSurface,
  dynamicToolTitle,
  formatReadToolLabel,
  formatSearchToolLabel,
} from "@t3tools/shared/toolActivity";
import { compactDynamicToolOutput } from "@t3tools/shared/toolOutput";

import type { TranscriptItem } from "./t3";

export type DynamicToolItem = Extract<TranscriptItem["item"], { readonly type: "dynamic_tool" }>;

export type DynamicToolIcon =
  "file-text" | "file-diff" | "terminal" | "search" | "globe" | "git-branch" | "monitor" | "code";

export interface DynamicToolBody {
  readonly args: ReturnType<typeof toolCallLines>["args"];
  readonly argsText: string | null;
  readonly output: string | null;
  readonly loading: boolean;
  readonly outputOmitted: boolean;
}

function t3McpLabel(item: DynamicToolItem, def: T3McpToolDefinition): string {
  if (item.status === "running" || item.status === "pending") return `${def.labels[1]} ${def.labels[3]}`;
  if (item.status === "completed") return `${def.labels[2]} ${def.labels[3]}`;
  return def.displayName;
}

function classifiedToolLabel(item: DynamicToolItem): string | null {
  const classified = classifyToolActivity({
    itemType: "dynamic_tool_call",
    data: { toolName: item.toolName ?? undefined, input: item.input },
  });
  if (classified === "read") {
    const [readPath] = collectToolFilePaths({ input: item.input });
    if (readPath) return formatReadToolLabel(readPath);
  }
  if (classified === "search") {
    const searchLabel = formatSearchToolLabel({ input: item.input });
    if (searchLabel) return searchLabel;
  }
  return null;
}

/** Human-readable one-line label for a `dynamic_tool` item. */
export function dynamicToolLabel(item: DynamicToolItem): string {
  const special = dynamicToolTitle(item.toolName, item.input, item.title);
  if (special) return special;
  const trimmedTitle = item.title?.trim();
  if (trimmedTitle) return trimmedTitle;
  const def = resolveT3McpToolDefinition(item.toolName, item.input);
  if (def) return t3McpLabel(item, def);
  const classified = classifiedToolLabel(item);
  if (classified) return classified;
  const trimmedName = item.toolName?.trim();
  if (trimmedName) return trimmedName;
  return "Tool call";
}

const MCP_ICON_MAP: Readonly<Record<T3McpToolDefinition["icon"], DynamicToolIcon | undefined>> = {
  browser: "globe",
  "pull-request": "git-branch",
  device: "monitor",
  "t3-code": undefined,
};

const ACTIVITY_ICON_MAP: Readonly<Record<string, DynamicToolIcon | undefined>> = {
  read: "file-text",
  file_change: "file-diff",
  command: "terminal",
  search: "search",
};

/** Context icon matching the tool's semantic activity or surface. */
export function dynamicToolIcon(item: DynamicToolItem): DynamicToolIcon {
  const def = resolveT3McpToolDefinition(item.toolName, item.input);
  const mcpIcon = def ? MCP_ICON_MAP[def.icon] : undefined;
  if (mcpIcon) return mcpIcon;
  const classified = classifyToolActivity({
    itemType: "dynamic_tool_call",
    data: { toolName: item.toolName ?? undefined, input: item.input },
  });
  const activityIcon = ACTIVITY_ICON_MAP[classified];
  if (activityIcon) return activityIcon;
  if (dynamicToolSurface(item.toolName, item.input) === "computer") return "monitor";
  return "code";
}

function resolvedTool(item: DynamicToolItem, detail: TranscriptItem["item"] | undefined): DynamicToolItem {
  return detail?.type === "dynamic_tool" ? detail : item;
}

/** Whether the tool call failed (either at provider level or inside its MCP result payload). */
export function dynamicToolFailed(item: DynamicToolItem, detail?: TranscriptItem["item"]): boolean {
  if (item.status === "failed") return true;
  const resolved = resolvedTool(item, detail);
  return compactDynamicToolOutput(resolved.output, resolved.toolName)?.isError === true;
}

/** Inline markdown message emitted by a completed `send_to_user` tool call, if any. */
export function dynamicToolSentMessage(item: DynamicToolItem, detail?: TranscriptItem["item"]): string | null {
  if (item.status !== "completed") return null;
  const resolved = resolvedTool(item, detail);
  return compactDynamicToolOutput(resolved.output, resolved.toolName)?.sentMessage ?? null;
}

/** Whether a `dynamic_tool` row has inspectable arguments or output to disclose. */
export function dynamicToolHasDetail(item: DynamicToolItem): boolean {
  return turnItemHasDetail(item) || turnItemOutputText(item) !== null;
}

/** Formats arguments and output for an expanded `dynamic_tool` block, accounting for lazy detail fetches. */
export function dynamicToolBody(item: DynamicToolItem, full: TranscriptItem["item"] | undefined): DynamicToolBody {
  if (full === undefined) {
    const { args, argsText } = toolCallLines({ args: item.input });
    return { args, argsText, output: null, loading: true, outputOmitted: false };
  }
  const resolved = resolvedTool(item, full);
  const { args, argsText } = toolCallLines({ args: resolved.input });
  const output = turnItemOutputText(resolved);
  return {
    args,
    argsText,
    output,
    loading: false,
    outputOmitted: resolved.outputOmitted === true && output === null,
  };
}

/** Plain-text representation copied by `yy` in transcript navigation. */
export function dynamicToolCopyText(item: DynamicToolItem): string {
  const sent = dynamicToolSentMessage(item);
  if (sent) return sent;
  const { args, argsText } = toolCallLines({ args: item.input });
  const inputText = args ? args.map((entry) => `${entry.key}: ${entry.text}`).join("\n") : argsText;
  const outputText = turnItemOutputText(item);
  return [dynamicToolLabel(item), inputText, outputText].filter((part): part is string => Boolean(part)).join("\n");
}
