import { dynamicToolCopyText, dynamicToolHasDetail, dynamicToolIsInline } from "./dynamicTool";
import type { TranscriptItem } from "./t3";

type Item = TranscriptItem["item"];

/** Items drawn as a collapsible block: thinking, commands, file changes, checkpoints, and tools with detail. */
export function expandable(item: Item): boolean {
  if (item.type === "dynamic_tool") {
    if (dynamicToolIsInline(item)) return false;
    return dynamicToolHasDetail(item) || item.status === "running";
  }
  return (
    item.type === "reasoning" ||
    item.type === "command_execution" ||
    item.type === "file_change" ||
    item.type === "checkpoint"
  );
}

type Extractors = { readonly [K in Item["type"]]?: (item: Extract<Item, { type: K }>) => string };

const TEXT: Extractors = {
  user_message: (item) => item.text,
  assistant_message: (item) => item.text,
  reasoning: (item) => item.text,
  command_execution: (item) => (item.output ? `$ ${item.input}\n${item.output}` : `$ ${item.input}`),
  file_change: (item) => item.diffStr ?? item.fileName,
  dynamic_tool: (item) => dynamicToolCopyText(item),
  proposed_plan: (item) => item.markdown,
  todo_list: (item) =>
    item.steps.map((step) => `- [${step.status === "completed" ? "x" : " "}] ${step.text}`).join("\n"),
  error: (item) => item.failure.message,
};

/** The other types (and types added upstream later): their message, else their title, else the type. */
function fallbackText(item: Item): string {
  if ("message" in item && typeof item.message === "string") return item.message;
  if ("title" in item && typeof item.title === "string") return item.title;
  return item.type;
}

/** What `yy` copies: the text a reader would want from the item. */
export function itemText(item: Item): string {
  // TEXT[item.type] takes exactly this item's type; TypeScript can't correlate the two by itself.
  const own = TEXT[item.type] as ((item: Item) => string) | undefined;
  return own ? own(item) : fallbackText(item);
}
