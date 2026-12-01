import type { Issue } from "@context/issues/core";
import { describe, expect, it } from "vitest";

import {
  buildIssueRefCandidates,
  extractIssueRefs,
  findActiveIssueRefQuery,
  findIssueRefSpans,
  formatIssueRefTooltip,
  issueRefReplacement,
} from "./issueRefs";

function makeIssue(id: string, overrides: Partial<Issue> = {}): Issue {
  return {
    id,
    title: `Issue ${id}`,
    status: "open",
    tags: [],
    blockedBy: [],
    attachments: [],
    notes: [],
    createdAt: "2026-11-28T00:00:00.000Z",
    updatedAt: "2026-11-28T00:00:00.000Z",
    createdBy: "vin",
    device: "agents-ui",
    ...overrides,
  };
}

describe("findActiveIssueRefQuery", () => {
  it("triggers on # at start of line, after whitespace, or after opening punctuation", () => {
    expect(findActiveIssueRefQuery("#", 1)).toEqual({ from: 0, to: 1, query: "" });
    expect(findActiveIssueRefQuery("#fc7", 4)).toEqual({ from: 0, to: 4, query: "fc7" });
    expect(findActiveIssueRefQuery("See #", 5)).toEqual({ from: 4, to: 5, query: "" });
    expect(findActiveIssueRefQuery("See #katex", 10)).toEqual({ from: 4, to: 10, query: "katex" });
    expect(findActiveIssueRefQuery("Blocked by (#ctx-fc7c52", 23)).toEqual({ from: 12, to: 23, query: "ctx-fc7c52" });
    expect(findActiveIssueRefQuery("Line 1\n[#verify", 15)).toEqual({ from: 8, to: 15, query: "verify" });
  });

  it("dismisses immediately on markdown headings (# , ##, ###) and trailing spaces", () => {
    expect(findActiveIssueRefQuery("# ", 2)).toBeNull();
    expect(findActiveIssueRefQuery("# Heading", 1)).toBeNull();
    expect(findActiveIssueRefQuery("# Heading", 9)).toBeNull();
    expect(findActiveIssueRefQuery("##", 2)).toBeNull();
    expect(findActiveIssueRefQuery("## ", 3)).toBeNull();
    expect(findActiveIssueRefQuery("### Title", 3)).toBeNull();
    expect(findActiveIssueRefQuery("See #katex ", 11)).toBeNull();
  });

  it("ignores hashes inside words, URLs, inline code spans, fenced code blocks, and mid-token edits", () => {
    expect(findActiveIssueRefQuery("C#", 2)).toBeNull();
    expect(findActiveIssueRefQuery("foo#bar", 7)).toBeNull();
    expect(findActiveIssueRefQuery("https://example.com/docs#fc7", 28)).toBeNull();
    expect(findActiveIssueRefQuery("https://example.com/#fc7", 24)).toBeNull();
    expect(findActiveIssueRefQuery("Check `#fc7", 11)).toBeNull();
    expect(findActiveIssueRefQuery("Check `see #fc7`", 15)).toBeNull();
    expect(findActiveIssueRefQuery("```ts\n#fc7", 10)).toBeNull();
    expect(findActiveIssueRefQuery("~~~\n#fc7", 8)).toBeNull();
    expect(findActiveIssueRefQuery("See #ctx-fc7c52", 6)).toBeNull();

    // After closing a code span or fenced block, # triggers normally again
    expect(findActiveIssueRefQuery("`code` #fc7", 11)).toEqual({ from: 7, to: 11, query: "fc7" });
    expect(findActiveIssueRefQuery("```\ncode\n```\n#fc7", 17)).toEqual({ from: 13, to: 17, query: "fc7" });
  });
});

describe("findIssueRefSpans & extractIssueRefs", () => {
  it("finds valid #ctx-xxxxxx (and legacy #i-xxxxxx) spans with proper boundaries and excludes code/URLs", () => {
    const md = [
      "Follow up on #ctx-fc7c52 and (#i-AB12CD).",
      "Ignore `#ctx-111111`, https://example.com/#ctx-222222, foo#ctx-333333, #ctx-444444extra, #ctx-123.",
      "```",
      "#ctx-555555",
      "```",
      "Duplicate #ctx-fc7c52 and **#ctx-99aabb**!",
    ].join("\n");

    expect(findIssueRefSpans(md).map((s) => s.id)).toEqual(["ctx-fc7c52", "ctx-ab12cd", "ctx-fc7c52", "ctx-99aabb"]);
    expect(extractIssueRefs(md)).toEqual(["ctx-fc7c52", "ctx-ab12cd", "ctx-99aabb"]);
  });
});

describe("buildIssueRefCandidates", () => {
  const issues = [
    makeIssue("ctx-cur000", {
      title: "Current issue being edited",
      status: "in_progress",
      updatedAt: "2026-11-28T20:00:00Z",
    }),
    makeIssue("ctx-fc7c52", {
      title: "GitHub-like hash issue references",
      status: "in_progress",
      app: "agents",
      tags: ["editor"],
      updatedAt: "2026-11-28T18:00:00Z",
    }),
    makeIssue("ctx-aa11bb", {
      title: "KaTeX live preview math rendering",
      status: "open",
      app: "sidebar",
      tags: ["math"],
      updatedAt: "2026-11-28T19:00:00Z",
    }),
    makeIssue("ctx-bb22cc", {
      title: "Verify queue layout polish",
      status: "verify",
      app: "agents",
      updatedAt: "2026-11-28T17:00:00Z",
    }),
    makeIssue("ctx-cc33dd", {
      title: "KaTeX font sizing regression",
      status: "closed",
      app: "sidebar",
      updatedAt: "2026-11-28T21:00:00Z",
    }),
    makeIssue("ctx-dd44ee", {
      title: "Canvas pan inertia",
      status: "later",
      app: "canvas",
      updatedAt: "2026-11-28T16:00:00Z",
    }),
    makeIssue("ctx-ee55ff", {
      title: "Old dismissed experiment",
      status: "dismissed",
      updatedAt: "2026-11-28T22:00:00Z",
    }),
  ];
  const byId = new Map(issues.map((i) => [i.id, i]));

  it("excludes currentIssueId and ranks active/open/verify above later/closed/dismissed", () => {
    const results = buildIssueRefCandidates(byId, "ctx-cur000", "");
    expect(results.map((i) => i.id)).toEqual([
      "ctx-fc7c52",
      "ctx-aa11bb",
      "ctx-bb22cc",
      "ctx-dd44ee",
      "ctx-cc33dd",
      "ctx-ee55ff",
    ]);
  });

  it("fuzzy matches by short hex ID, full ID, title, app, and tags while boosting open over closed", () => {
    expect(buildIssueRefCandidates(byId, "ctx-cur000", "fc7")[0]?.id).toBe("ctx-fc7c52");
    expect(buildIssueRefCandidates(byId, "ctx-cur000", "ctx-bb22")[0]?.id).toBe("ctx-bb22cc");
    expect(buildIssueRefCandidates(byId, "ctx-cur000", "canvas")[0]?.id).toBe("ctx-dd44ee");
    expect(buildIssueRefCandidates(byId, "ctx-cur000", "editor")[0]?.id).toBe("ctx-fc7c52");

    // Open KaTeX issue outranks closed KaTeX issue
    const katex = buildIssueRefCandidates(byId, "ctx-cur000", "katex");
    expect(katex.map((i) => i.id)).toEqual(["ctx-aa11bb", "ctx-cc33dd"]);
  });
});

describe("issueRefReplacement & formatIssueRefTooltip", () => {
  it("inserts #id with trailing space unless one already follows", () => {
    expect(issueRefReplacement("See #fc", { from: 4, to: 7, query: "fc" }, "ctx-fc7c52")).toEqual({
      from: 4,
      to: 7,
      insert: "#ctx-fc7c52 ",
      anchor: 16,
    });
    expect(issueRefReplacement("See #fc now", { from: 4, to: 7, query: "fc" }, "ctx-fc7c52")).toEqual({
      from: 4,
      to: 7,
      insert: "#ctx-fc7c52",
      anchor: 16,
    });
  });

  it("formats hover tooltips without centered dots", () => {
    const tip = formatIssueRefTooltip("ctx-fc7c52", {
      id: "ctx-fc7c52",
      title: "Hash issue refs",
      status: "in_progress",
      app: "agents",
    });
    expect(tip).toBe("#ctx-fc7c52 — Hash issue refs (Active, agents)");
    expect(tip).not.toContain("·");
    expect(formatIssueRefTooltip("ctx-deadbe")).toBe("#ctx-deadbe");
  });
});
