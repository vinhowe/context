import { ChatAttachmentId, type ChatAttachment, type OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import {
  collectQuestionAttachments,
  derivePendingCardRequests,
  LINK_ACCESS_OPTIONS,
  questionAttachmentDraftMeta,
  resolvedQuestionAttachments,
} from "./requestCards";

type ProjectedRow = Pick<OrchestrationV2ProjectedTurnItem, "item" | "visibility">;

function row(item: Record<string, unknown>, visibility: ProjectedRow["visibility"] = "local"): ProjectedRow {
  return { item, visibility } as unknown as ProjectedRow;
}

function makeAttachment(id: string, name: string): ChatAttachment {
  return {
    type: "file",
    id: ChatAttachmentId.make(id),
    name,
    mimeType: "text/plain",
    sizeBytes: 128,
  };
}

describe("derivePendingCardRequests", () => {
  it("extracts only local pending secret, link, handoff, and feedback requests", () => {
    const result = derivePendingCardRequests([
      row({ type: "secret_request", id: "s1", secretStatus: "pending" }),
      row({ type: "secret_request", id: "s2", secretStatus: "saved" }),
      row({ type: "secret_request", id: "s3", secretStatus: "pending" }, "inherited"),
      row({ type: "link_request", id: "l1", linkStatus: "pending" }),
      row({ type: "link_request", id: "l2", linkStatus: "declined" }),
      row({ type: "handoff_request", id: "h1", handoffStatus: "pending" }),
      row({ type: "handoff_request", id: "h2", handoffStatus: "accepted" }),
      row({ type: "feedback_request", id: "f1", feedbackStatus: "pending" }),
      row({ type: "feedback_request", id: "f2", feedbackStatus: "sent" }),
    ]);

    expect(result.secrets.map((item) => item.id)).toEqual(["s1"]);
    expect(result.links.map((item) => item.id)).toEqual(["l1"]);
    expect(result.handoffs.map((item) => item.id)).toEqual(["h1"]);
    expect(result.feedbacks.map((item) => item.id)).toEqual(["f1"]);
  });
});

describe("question attachment helpers", () => {
  it("reports ready counts and blocks while uploading or failed", () => {
    expect(questionAttachmentDraftMeta([])).toEqual({ attachmentCount: 0, attachmentsBlocked: false });
    expect(questionAttachmentDraftMeta([{ status: "ready" }, { status: "ready" }])).toEqual({
      attachmentCount: 2,
      attachmentsBlocked: false,
    });
    expect(questionAttachmentDraftMeta([{ status: "ready" }, { status: "uploading" }])).toEqual({
      attachmentCount: 1,
      attachmentsBlocked: true,
    });
    expect(questionAttachmentDraftMeta([{ status: "failed" }])).toEqual({
      attachmentCount: 0,
      attachmentsBlocked: true,
    });
  });

  it("collects non-empty question attachment lists and omits empty questions", () => {
    const a1 = makeAttachment("a1", "log.txt");
    expect(collectQuestionAttachments({ q1: [], q2: [] })).toBeUndefined();
    expect(collectQuestionAttachments({ q1: [a1], q2: [] })).toEqual({ q1: [a1] });
  });

  it("flattens attachments from resolved questionAnswer payloads", () => {
    const a1 = makeAttachment("a1", "a.txt");
    const a2 = makeAttachment("a2", "b.txt");
    expect(resolvedQuestionAttachments(undefined)).toEqual([]);
    expect(resolvedQuestionAttachments({ attachmentsByQuestionId: { q1: [a1], q2: [a2] } })).toEqual([a1, a2]);
  });

  it("offers all five access levels for peer links", () => {
    expect(LINK_ACCESS_OPTIONS.map((option) => option.value)).toEqual([
      "read-only",
      "approval-required",
      "auto-accept-edits",
      "auto",
      "full-access",
    ]);
  });
});
