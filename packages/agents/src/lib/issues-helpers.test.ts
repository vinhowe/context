import { describe, expect, it } from "vitest";

import { isIssueBlocked, tabForIssue, tabForStatus } from "./issues-helpers";

describe("tabForStatus", () => {
  it("routes open unblocked issues to ready and blocked open issues to all", () => {
    expect(tabForStatus("open")).toBe("ready");
    expect(tabForStatus("open", false)).toBe("ready");
    expect(tabForStatus("open", true)).toBe("all");
  });

  it("routes each other status to its corresponding tab", () => {
    expect(tabForStatus("verify")).toBe("verify");
    expect(tabForStatus("in_progress")).toBe("active");
    expect(tabForStatus("later")).toBe("later");
    expect(tabForStatus("closed")).toBe("all");
    expect(tabForStatus("dismissed")).toBe("all");
  });
});

describe("tabForIssue", () => {
  it("routes an open issue to ready when blockers are absent or unblocking", () => {
    const byId = new Map([
      ["i-1", { status: "verify" as const }],
      ["i-2", { status: "closed" as const }],
      ["i-3", { status: "dismissed" as const }],
    ]);
    expect(isIssueBlocked({ blockedBy: [] }, byId)).toBe(false);
    expect(isIssueBlocked({ blockedBy: ["i-1", "i-2", "i-3", "i-missing"] }, byId)).toBe(false);
    expect(tabForIssue({ status: "open", blockedBy: [] }, byId)).toBe("ready");
    expect(tabForIssue({ status: "open", blockedBy: ["i-1", "i-2"] }, byId)).toBe("ready");
  });

  it("routes a blocked open issue to all when a blocker is open, in_progress, or later", () => {
    const byId = new Map([
      ["i-open", { status: "open" as const }],
      ["i-wip", { status: "in_progress" as const }],
      ["i-later", { status: "later" as const }],
    ]);
    expect(tabForIssue({ status: "open", blockedBy: ["i-open"] }, byId)).toBe("all");
    expect(tabForIssue({ status: "open", blockedBy: ["i-wip"] }, byId)).toBe("all");
    expect(tabForIssue({ status: "open", blockedBy: ["i-later"] }, byId)).toBe("all");
  });

  it("respects non-open statuses regardless of blockers", () => {
    const byId = new Map([["i-open", { status: "open" as const }]]);
    expect(tabForIssue({ status: "verify", blockedBy: ["i-open"] }, byId)).toBe("verify");
    expect(tabForIssue({ status: "in_progress", blockedBy: ["i-open"] }, byId)).toBe("active");
    expect(tabForIssue({ status: "later", blockedBy: ["i-open"] }, byId)).toBe("later");
  });
});
