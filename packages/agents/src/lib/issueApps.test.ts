import { describe, expect, it } from "vitest";

import {
  countIssuesByApp,
  detectAppMention,
  filterAppCandidates,
  findActiveAtQuery,
  ISSUE_APPS,
  issueAppOf,
  normalizeIssueApp,
  stepIssueApp,
  stripLeadingAppPrefix,
} from "./issueApps";

describe("normalizeIssueApp", () => {
  it("normalizes canonical ids, aliases, mixed case, and leading @", () => {
    expect(normalizeIssueApp("agents")).toBe("agents");
    expect(normalizeIssueApp("sidebar")).toBe("sidebar");
    expect(normalizeIssueApp("sidebar-writing")).toBe("sidebar");
    expect(normalizeIssueApp("canvas")).toBe("canvas");
    expect(normalizeIssueApp("canvas-web")).toBe("canvas");
    expect(normalizeIssueApp("ipad")).toBe("canvas-ipad");
    expect(normalizeIssueApp("canvas-ipad")).toBe("canvas-ipad");
    expect(normalizeIssueApp("hub")).toBe("hub");
    expect(normalizeIssueApp("context-hub")).toBe("hub");
    expect(normalizeIssueApp("note-hub")).toBe("hub");
    expect(normalizeIssueApp("  @IPAD  ")).toBe("canvas-ipad");
    expect(normalizeIssueApp("@Canvas-Web")).toBe("canvas");
  });

  it("returns null for empty or unknown values", () => {
    expect(normalizeIssueApp(null)).toBeNull();
    expect(normalizeIssueApp(undefined)).toBeNull();
    expect(normalizeIssueApp("")).toBeNull();
    expect(normalizeIssueApp("   ")).toBeNull();
    expect(normalizeIssueApp("unknown-app")).toBeNull();
  });
});

describe("issueAppOf", () => {
  it("prefers issue.app and falls back to matching tags including @-prefixed legacy tags", () => {
    expect(issueAppOf({ app: "canvas-web", tags: ["sidebar"] })).toBe("canvas");
    expect(issueAppOf({ tags: ["bug", "@ipad"] })).toBe("canvas-ipad");
    expect(issueAppOf({ tags: ["@canvas-ipad"] })).toBe("canvas-ipad");
    expect(issueAppOf({ tags: ["note-hub"] })).toBe("hub");
    expect(issueAppOf({ app: "unknown", tags: ["@sidebar"] })).toBe("sidebar");
    expect(issueAppOf({ tags: ["p1", "ux"] })).toBeNull();
  });
});

describe("detectAppMention", () => {
  it("detects leading and mid-sentence @app mentions with valid boundaries", () => {
    expect(detectAppMention("@canvas Fix zoom")).toEqual({ app: "canvas", start: 0, end: 7, isLeading: true });
    expect(detectAppMention("@ipad: Pencil palm rejection")).toEqual({
      app: "canvas-ipad",
      start: 0,
      end: 5,
      isLeading: true,
    });
    expect(detectAppMention("  @canvas-ipad, lag")).toEqual({
      app: "canvas-ipad",
      start: 2,
      end: 14,
      isLeading: true,
    });
    expect(detectAppMention("Sync @canvas state")).toEqual({ app: "canvas", start: 5, end: 12, isLeading: false });
    expect(detectAppMention("Check @hub")).toEqual({ app: "hub", start: 6, end: 10, isLeading: false });
    expect(detectAppMention("Ignore @unknown then @agents")).toEqual({
      app: "agents",
      start: 21,
      end: 28,
      isLeading: false,
    });
  });

  it("ignores email addresses and domain-like tokens", () => {
    expect(detectAppMention("Email foo@canvas.com for help")).toBeNull();
    expect(detectAppMention("Contact user@agents")).toBeNull();
    expect(detectAppMention("Visit @canvas.com today")).toBeNull();
  });
});

describe("stripLeadingAppPrefix", () => {
  it("strips leading @app prefix tokens cleanly while keeping mid-sentence mentions intact", () => {
    expect(stripLeadingAppPrefix("@canvas Fix zoom")).toEqual({ app: "canvas", title: "Fix zoom" });
    expect(stripLeadingAppPrefix("@canvas: Fix zoom")).toEqual({ app: "canvas", title: "Fix zoom" });
    expect(stripLeadingAppPrefix("@ipad, Pencil jitter")).toEqual({ app: "canvas-ipad", title: "Pencil jitter" });
    expect(stripLeadingAppPrefix("Sync @canvas state")).toEqual({ app: "canvas", title: "Sync @canvas state" });
    expect(stripLeadingAppPrefix("Plain title")).toEqual({ app: null, title: "Plain title" });
    expect(stripLeadingAppPrefix("@canvas")).toEqual({ app: "canvas", title: "" });
  });
});

describe("findActiveAtQuery", () => {
  it("matches active @ tokens at line start or after whitespace up to head", () => {
    expect(findActiveAtQuery("@", 1)).toEqual({ from: 0, to: 1, query: "" });
    expect(findActiveAtQuery("@can", 4)).toEqual({ from: 0, to: 4, query: "can" });
    expect(findActiveAtQuery("Sync @ip", 8)).toEqual({ from: 5, to: 8, query: "ip" });
    expect(findActiveAtQuery("Title\n@side", 11)).toEqual({ from: 6, to: 11, query: "side" });
    expect(findActiveAtQuery("@can fix", 4)).toEqual({ from: 0, to: 4, query: "can" });
  });

  it("returns null inside emails, mid-word, or after spaces", () => {
    expect(findActiveAtQuery("foo@can", 7)).toBeNull();
    expect(findActiveAtQuery("@canvas ", 8)).toBeNull();
    expect(findActiveAtQuery("@canvas.com", 4)).toBeNull();
    expect(findActiveAtQuery("hello world", 11)).toBeNull();
  });
});

describe("filterAppCandidates & countIssuesByApp", () => {
  it("filters canonical apps by prefix and fuzzy query", () => {
    expect(filterAppCandidates("")).toEqual(ISSUE_APPS);
    expect(filterAppCandidates("can").map((a) => a.id)).toEqual(["canvas", "canvas-ipad"]);
    expect(filterAppCandidates("ip").map((a) => a.id)).toEqual(["canvas-ipad"]);
    expect(filterAppCandidates("hub").map((a) => a.id)).toEqual(["hub"]);
    expect(filterAppCandidates("side").map((a) => a.id)).toEqual(["sidebar"]);
    expect(filterAppCandidates("sb")[0]?.id).toBe("sidebar");
    expect(filterAppCandidates("zzz")).toEqual([]);
  });

  it("counts issues per canonical app including tag fallbacks", () => {
    expect(
      countIssuesByApp([
        { app: "canvas", tags: [] },
        { app: "canvas-web", tags: [] },
        { tags: ["@ipad"] },
        { tags: ["misc"] },
      ]),
    ).toEqual({
      agents: 0,
      sidebar: 0,
      canvas: 2,
      "canvas-ipad": 1,
      hub: 0,
    });
  });

  it("steps through All and canonical apps with wrap-around", () => {
    expect(stepIssueApp(null, 1)).toBe("agents");
    expect(stepIssueApp("agents", 1)).toBe("sidebar");
    expect(stepIssueApp("hub", 1)).toBeNull();
    expect(stepIssueApp(null, -1)).toBe("hub");
    expect(stepIssueApp("agents", -1)).toBeNull();
  });
});
