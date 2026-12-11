/**
 * Presentation, classification, and detail extraction for `dynamic_tool` transcript items,
 * delegating to upstream T3 helpers so labels, inline HTML renders, and tool images match T3 proper.
 */
import {
  toolCallLines,
  turnItemHasDetail,
  turnItemOutputImages,
  turnItemOutputText,
} from "@t3tools/client-runtime/work-log/item-detail";
import {
  HTML_RENDER_DEFAULT_FONTS,
  htmlRenderTheme,
  type HtmlRenderReference,
  type HtmlRenderTheme,
} from "@t3tools/shared/htmlRender";
import { resolveT3McpToolDefinition, type T3McpToolDefinition } from "@t3tools/shared/t3McpToolPresentation";
import {
  T3_CODE_DARK_THEME_COLORS,
  T3_CODE_LIGHT_THEME_COLORS,
  type ThemeAppearance,
} from "@t3tools/shared/themePalettes";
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
type DynamicToolOutputImage = ReturnType<typeof turnItemOutputImages>[number];

export type DynamicToolIcon =
  "file-text" | "file-diff" | "terminal" | "search" | "globe" | "git-branch" | "monitor" | "code";

export interface DynamicToolBody {
  readonly args: ReturnType<typeof toolCallLines>["args"];
  readonly argsText: string | null;
  readonly output: string | null;
  readonly images: readonly DynamicToolOutputImage[];
  readonly loading: boolean;
  readonly outputOmitted: boolean;
}

const CONTEXT_THEME_VARS = [
  "--background",
  "--foreground",
  "--muted",
  "--muted-foreground",
  "--card",
  "--card-foreground",
  "--popover",
  "--popover-foreground",
  "--secondary",
  "--secondary-foreground",
  "--border",
  "--input",
  "--ring",
  "--primary",
  "--primary-foreground",
  "--destructive",
  "--destructive-foreground",
  "--warning",
  "--warning-foreground",
  "--success",
  "--success-foreground",
  "--info",
  "--info-foreground",
  "--font-sans",
  "--font-mono",
] as const;

/** Builds an upstream `HtmlRenderTheme` overlaid with Context's live CSS custom properties when available. */
export function buildContextHtmlRenderTheme(
  appearance: ThemeAppearance,
  readVar?: (name: string) => string | null | undefined,
): HtmlRenderTheme {
  const base = htmlRenderTheme(
    appearance === "dark" ? T3_CODE_DARK_THEME_COLORS : T3_CODE_LIGHT_THEME_COLORS,
    appearance,
    HTML_RENDER_DEFAULT_FONTS,
  );
  if (!readVar) return base;
  const overrides: Record<string, string> = {};
  for (const name of CONTEXT_THEME_VARS) {
    const value = readVar(name)?.trim();
    if (value) overrides[name] = value;
  }
  return {
    appearance: base.appearance,
    variables: { ...base.variables, ...overrides },
  };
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

/** Inline HTML page reference emitted by a completed `html_render` tool call, if any. */
export function dynamicToolHtmlRender(
  item: DynamicToolItem,
  detail?: TranscriptItem["item"],
): HtmlRenderReference | null {
  if (item.status !== "completed") return null;
  const resolved = resolvedTool(item, detail);
  const compact = compactDynamicToolOutput(resolved.output, resolved.toolName);
  if (!compact || compact.isError) return null;
  return compact.htmlRender ?? null;
}

/** Whether a `dynamic_tool` renders inline (HTML page or `send_to_user` message) rather than as a disclosure row. */
export function dynamicToolIsInline(item: DynamicToolItem): boolean {
  return dynamicToolHtmlRender(item) !== null || dynamicToolSentMessage(item) !== null;
}

/** Whether a `dynamic_tool` row has inspectable arguments, text output, or images to disclose. */
export function dynamicToolHasDetail(item: DynamicToolItem): boolean {
  if (dynamicToolIsInline(item)) return false;
  return turnItemHasDetail(item) || turnItemOutputText(item) !== null || turnItemOutputImages(item).length > 0;
}

/** Formats arguments, text output, and images for an expanded `dynamic_tool` block. */
export function dynamicToolBody(item: DynamicToolItem, full: TranscriptItem["item"] | undefined): DynamicToolBody {
  if (full === undefined) {
    const { args, argsText } = toolCallLines({ args: item.input });
    return { args, argsText, output: null, images: [], loading: true, outputOmitted: false };
  }
  const resolved = resolvedTool(item, full);
  const { args, argsText } = toolCallLines({ args: resolved.input });
  const output = turnItemOutputText(resolved);
  const images = turnItemOutputImages(resolved);
  return {
    args,
    argsText,
    output,
    images,
    loading: false,
    outputOmitted: resolved.outputOmitted === true && output === null && images.length === 0,
  };
}

/** Plain-text representation copied by `yy` in transcript navigation. */
export function dynamicToolCopyText(item: DynamicToolItem): string {
  const sent = dynamicToolSentMessage(item);
  if (sent) return sent;
  const rendered = dynamicToolHtmlRender(item);
  if (rendered) return rendered.title;
  const { args, argsText } = toolCallLines({ args: item.input });
  const inputText = args ? args.map((entry) => `${entry.key}: ${entry.text}`).join("\n") : argsText;
  const outputText = turnItemOutputText(item);
  return [dynamicToolLabel(item), inputText, outputText].filter((part): part is string => Boolean(part)).join("\n");
}
