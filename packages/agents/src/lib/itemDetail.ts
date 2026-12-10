/**
 * Detail-fetch eligibility and message text resolution for turn items whose body the server omitted.
 */
import { turnItemNeedsDetailFetch } from "@t3tools/client-runtime/work-log/item-detail";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts";

type TurnItem = OrchestrationV2ProjectedTurnItem["item"];
export type MessageTurnItem = Extract<TurnItem, { readonly type: "user_message" | "assistant_message" }>;

export type ResolvedMessageText =
  { readonly status: "ready"; readonly text: string } | { readonly status: "loading" } | { readonly status: "omitted" };

/** Whether `item` has server-withheld content that should be fetched via `orchestration.getTurnItem`. */
export function itemNeedsDetailFetch(item: TurnItem): boolean {
  if (item.type === "user_message" || item.type === "assistant_message") {
    return item.textOmitted === true;
  }
  return turnItemNeedsDetailFetch(item);
}

/** Resolves the display state of a user or assistant message, including on-demand detail loading. */
export function resolveMessageText(item: MessageTurnItem, detail: TurnItem | undefined): ResolvedMessageText {
  if (item.textOmitted !== true) return { status: "ready", text: item.text };
  if (detail === undefined) return { status: "loading" };
  if (detail.type === item.type && (detail.textOmitted !== true || detail.text.length > 0)) {
    return { status: "ready", text: detail.text };
  }
  return { status: "omitted" };
}
