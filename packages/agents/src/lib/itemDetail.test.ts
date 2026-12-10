import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import { itemNeedsDetailFetch, resolveMessageText, type MessageTurnItem } from "./itemDetail";

type TurnItem = OrchestrationV2ProjectedTurnItem["item"];

function makeUserMessage(overrides: Partial<MessageTurnItem> = {}): MessageTurnItem {
  return {
    type: "user_message",
    id: "item-u1",
    text: "Hello",
    attachments: [],
    ...overrides,
  } as unknown as MessageTurnItem;
}

function makeAssistantMessage(overrides: Partial<MessageTurnItem> = {}): MessageTurnItem {
  return {
    type: "assistant_message",
    id: "item-a1",
    text: "World",
    streaming: false,
    ...overrides,
  } as unknown as MessageTurnItem;
}

describe("itemNeedsDetailFetch", () => {
  it("flags user_message and assistant_message when textOmitted is true", () => {
    expect(itemNeedsDetailFetch(makeUserMessage({ text: "", textOmitted: true }))).toBe(true);
    expect(itemNeedsDetailFetch(makeAssistantMessage({ text: "", textOmitted: true }))).toBe(true);
    expect(itemNeedsDetailFetch(makeUserMessage())).toBe(false);
    expect(itemNeedsDetailFetch(makeAssistantMessage())).toBe(false);
  });

  it("delegates command_execution outputOmitted to upstream logic", () => {
    const omittedCmd = {
      type: "command_execution",
      id: "cmd-1",
      input: "ls",
      outputOmitted: true,
    } as unknown as TurnItem;
    const inlineCmd = {
      type: "command_execution",
      id: "cmd-2",
      input: "ls",
      output: "ok",
    } as unknown as TurnItem;
    expect(itemNeedsDetailFetch(omittedCmd)).toBe(true);
    expect(itemNeedsDetailFetch(inlineCmd)).toBe(false);
  });
});

describe("resolveMessageText", () => {
  it("returns ready immediately when text was not omitted", () => {
    const item = makeUserMessage({ text: "inline body" });
    expect(resolveMessageText(item, undefined)).toEqual({ status: "ready", text: "inline body" });
  });

  it("returns loading while omitted detail is in flight", () => {
    const item = makeAssistantMessage({ text: "", textOmitted: true });
    expect(resolveMessageText(item, undefined)).toEqual({ status: "loading" });
  });

  it("returns loaded text once turnItemDetail succeeds", () => {
    const item = makeAssistantMessage({ text: "", textOmitted: true });
    const full = makeAssistantMessage({ text: "Full restored reply" });
    expect(resolveMessageText(item, full)).toEqual({ status: "ready", text: "Full restored reply" });
  });

  it("falls back to omitted when fetch failed and returned the original omitted item", () => {
    const item = makeUserMessage({ text: "", textOmitted: true });
    expect(resolveMessageText(item, item)).toEqual({ status: "omitted" });
  });
});
