import type { Issue } from "@context/issues/core";
import { describe, expect, it } from "vitest";

import {
  blockedIssues,
  formatIssueDraft,
  ISSUE_TABS,
  isIssueBlocked,
  issueStatusLabel,
  TAB_LABELS,
  tabForIssue,
  tabForStatus,
} from "./issues-helpers";

function makeIssue(overrides: Partial<Issue> & { id: string }): Issue {
  return {
    title: `Issue ${overrides.id}`,
    status: "open",
    tags: [],
    blockedBy: [],
    attachments: [],
    notes: [],
    createdAt: "2026-11-28T00:00:00Z",
    updatedAt: "2026-11-28T00:00:00Z",
    createdBy: "vin",
    device: "agents-ui",
    ...overrides,
  };
}

describe("ISSUE_TABS", () => {
  it("lists blocked between active and later with a label", () => {
    expect(ISSUE_TABS).toEqual(["verify", "ready", "active", "blocked", "later", "copy", "all"]);
    expect(TAB_LABELS.blocked).toBe("Blocked");
  });
});

describe("issueStatusLabel", () => {
  it("maps every issue status to consistent user-facing wording with Active for in_progress", () => {
    expect(issueStatusLabel("in_progress")).toBe("Active");
    expect(issueStatusLabel("open")).toBe("Open");
    expect(issueStatusLabel("verify")).toBe("Verify");
    expect(issueStatusLabel("later")).toBe("Later");
    expect(issueStatusLabel("closed")).toBe("Closed");
    expect(issueStatusLabel("dismissed")).toBe("Dismissed");
  });
});

describe("tabForStatus", () => {
  it("routes open unblocked issues to ready and blocked open issues to blocked", () => {
    expect(tabForStatus("open")).toBe("ready");
    expect(tabForStatus("open", false)).toBe("ready");
    expect(tabForStatus("open", true)).toBe("blocked");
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

  it("routes a blocked open issue to blocked when a blocker is open, in_progress, or later", () => {
    const byId = new Map([
      ["i-open", { status: "open" as const }],
      ["i-wip", { status: "in_progress" as const }],
      ["i-later", { status: "later" as const }],
    ]);
    expect(tabForIssue({ status: "open", blockedBy: ["i-open"] }, byId)).toBe("blocked");
    expect(tabForIssue({ status: "open", blockedBy: ["i-wip"] }, byId)).toBe("blocked");
    expect(tabForIssue({ status: "open", blockedBy: ["i-later"] }, byId)).toBe("blocked");
  });

  it("respects non-open statuses regardless of blockers", () => {
    const byId = new Map([["i-open", { status: "open" as const }]]);
    expect(tabForIssue({ status: "verify", blockedBy: ["i-open"] }, byId)).toBe("verify");
    expect(tabForIssue({ status: "in_progress", blockedBy: ["i-open"] }, byId)).toBe("active");
    expect(tabForIssue({ status: "later", blockedBy: ["i-open"] }, byId)).toBe("later");
  });
});

describe("formatIssueDraft", () => {
  it("lists cross-issue asset:<sha>.<ext> citations from body and notes as .git/issues/assets paths", () => {
    const ownSha = "1".repeat(64);
    const otherSha = "2".repeat(64);
    const issue: Issue = {
      id: "i-abc123",
      title: "Fix chip overlap",
      body: `Compare ![own](asset:${ownSha}.png) with ![other](asset:${otherSha}.jpg)`,
      status: "open",
      tags: [],
      blockedBy: [],
      attachments: [{ sha: ownSha, ext: "png", caption: "own" }],
      notes: [
        {
          at: "2026-11-28T00:00:00.000Z",
          actor: "vin",
          text: `Still broken vs ![other](asset:${otherSha}.jpg)`,
        },
      ],
      createdAt: "2026-11-28T00:00:00.000Z",
      updatedAt: "2026-11-28T00:00:00.000Z",
      createdBy: "vin",
      device: "agents-ui",
    };
    const draft = formatIssueDraft(issue);
    expect(draft.text).toContain(`Attachments: .git/issues/assets/${ownSha}.png`);
    expect(draft.text).toContain(`Referenced assets: .git/issues/assets/${otherSha}.jpg`);
  });

  it("lists referenced #ctx-xxxxxx (and legacy #i-xxxxxx) issues with titles when present, excluding self", () => {
    const issue: Issue = {
      id: "ctx-abc123",
      title: "Fix chip overlap after #ctx-fc7c52",
      body: "Related to #ctx-fc7c52, #ctx-abc123, and #i-99aabb.",
      status: "open",
      tags: [],
      blockedBy: [],
      attachments: [],
      notes: [],
      createdAt: "2026-11-28T00:00:00.000Z",
      updatedAt: "2026-11-28T00:00:00.000Z",
      createdBy: "vin",
      device: "agents-ui",
    };
    const byId = new Map([["ctx-fc7c52", { id: "ctx-fc7c52", title: "Hash issue references" }]]);
    const draft = formatIssueDraft(issue, byId);
    expect(draft.text).toContain("Referenced issues: ctx-fc7c52 (Hash issue references), ctx-99aabb");
    expect(draft.text).not.toContain("Referenced issues: ctx-abc123");
  });
});

describe("blockedIssues", () => {
  it("returns only open issues with at least one non-unblocking blocker, sorted by createdAt", () => {
    const byId = new Map<string, Issue>([
      ["i-blocker", makeIssue({ id: "i-blocker", status: "open", createdAt: "2026-11-28T01:00:00Z" })],
      ["i-done", makeIssue({ id: "i-done", status: "closed", createdAt: "2026-11-28T01:00:00Z" })],
      [
        "i-blocked-2",
        makeIssue({ id: "i-blocked-2", status: "open", blockedBy: ["i-blocker"], createdAt: "2026-11-28T03:00:00Z" }),
      ],
      [
        "i-blocked-1",
        makeIssue({ id: "i-blocked-1", status: "open", blockedBy: ["i-blocker"], createdAt: "2026-11-28T02:00:00Z" }),
      ],
      ["i-unblocked", makeIssue({ id: "i-unblocked", status: "open", blockedBy: ["i-done"] })],
      ["i-wip-blocked", makeIssue({ id: "i-wip-blocked", status: "in_progress", blockedBy: ["i-blocker"] })],
    ]);
    expect(blockedIssues(byId).map((i) => i.id)).toEqual(["i-blocked-1", "i-blocked-2"]);
  });
});
