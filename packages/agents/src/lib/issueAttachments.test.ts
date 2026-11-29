import type { Issue } from "@context/issues/core";
import { describe, expect, it } from "vitest";

import {
  ASSET_URI_RE,
  buildAttachmentCandidates,
  citationInsertEdit,
  extractAssetRefs,
  findActiveImageCiteQuery,
  formatAttachmentCitation,
  imageCiteReplacement,
  issueAssetUrl,
  parseAssetUri,
  promptChipAttachments,
  replaceAssetUri,
  sanitizeCaption,
} from "./issueAttachments";

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);
const SHA_C = "c".repeat(64);
const SHA_D = "d".repeat(64);

function makeIssue(id: string, overrides: Partial<Issue> = {}): Issue {
  return {
    id,
    title: `Issue ${id}`,
    status: "verify",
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

describe("parseAssetUri & issueAssetUrl", () => {
  it("matches valid content-addressed asset URIs and rejects invalid ones", () => {
    expect(ASSET_URI_RE.test(`asset:${SHA_A}.png`)).toBe(true);
    expect(ASSET_URI_RE.test(`asset:${SHA_A.toUpperCase()}.JPG`)).toBe(true);
    expect(ASSET_URI_RE.test("asset:short.png")).toBe(false);
    expect(ASSET_URI_RE.test("asset:../escape.png")).toBe(false);
    expect(parseAssetUri(`asset:${SHA_A.toUpperCase()}.PNG`)).toEqual({
      sha: SHA_A,
      ext: "png",
      name: `${SHA_A}.png`,
    });
  });

  it("maps asset:<sha>.<ext> to hub URL, uses local preview when present, and passes through https?", () => {
    expect(issueAssetUrl(`asset:${SHA_A}.png`, "http://127.0.0.1:9330/")).toBe(
      `http://127.0.0.1:9330/issues/assets/${SHA_A}.png`,
    );
    expect(issueAssetUrl(`asset:${SHA_A}.png`, "")).toBe(`/issues/assets/${SHA_A}.png`);
    expect(issueAssetUrl("https://example.com/pic.png", "http://127.0.0.1:9330")).toBe("https://example.com/pic.png");
    expect(issueAssetUrl("javascript:alert(1)", "http://127.0.0.1:9330")).toBeUndefined();
    const local = new Map([[`${SHA_A}.png`, "blob:http://localhost/preview-1"]]);
    expect(issueAssetUrl(`asset:${SHA_A}.png`, "http://127.0.0.1:9330", local)).toBe("blob:http://localhost/preview-1");
  });
});

describe("formatAttachmentCitation, extractAssetRefs & replaceAssetUri", () => {
  it("sanitizes brackets and newlines in captions", () => {
    expect(sanitizeCaption("after [v2]\nline 2")).toBe("after v2 line 2");
    expect(formatAttachmentCitation({ sha: SHA_A.toUpperCase(), ext: "PNG", caption: "after [fixed]\nnow" })).toBe(
      `![after fixed now](asset:${SHA_A}.png)`,
    );
    expect(formatAttachmentCitation({ sha: SHA_B, ext: "jpg" })).toBe(`![](asset:${SHA_B}.jpg)`);
  });

  it("extracts unique asset refs in order and swaps URIs on bake", () => {
    const md = `Compare ![before](asset:${SHA_A}.png) with ![after](asset:${SHA_B}.jpg) and ![again](asset:${SHA_A}.png)`;
    expect(extractAssetRefs(md)).toEqual([
      { sha: SHA_A, ext: "png" },
      { sha: SHA_B, ext: "jpg" },
    ]);
    expect(replaceAssetUri(md, `${SHA_A}.png`, `${SHA_C}.png`)).toBe(
      `Compare ![before](asset:${SHA_C}.png) with ![after](asset:${SHA_B}.jpg) and ![again](asset:${SHA_C}.png)`,
    );
  });
});

describe("findActiveImageCiteQuery & replacements", () => {
  it("triggers on ![ and ![query, stopping on ], (, ), newline, or completed link", () => {
    expect(findActiveImageCiteQuery("![", 2)).toEqual({ from: 0, to: 2, query: "" });
    expect(findActiveImageCiteQuery("See ![after", 11)).toEqual({ from: 4, to: 11, query: "after" });
    expect(findActiveImageCiteQuery("Line 1\nLook at ![i-abc", 22)).toEqual({ from: 15, to: 22, query: "i-abc" });
    expect(findActiveImageCiteQuery("![after]", 8)).toBeNull();
    expect(findActiveImageCiteQuery("![after](asset:foo)", 19)).toBeNull();
    expect(findActiveImageCiteQuery("![after](asset:foo)", 7)).toBeNull();
    expect(findActiveImageCiteQuery("![foo\nbar", 9)).toBeNull();
  });

  it("replaces ![query cleanly with the chosen citation", () => {
    const query = findActiveImageCiteQuery("Still clipped in ![aft", 22);
    expect(query).not.toBeNull();
    const citation = `![after](asset:${SHA_A}.png)`;
    expect(imageCiteReplacement(query!, citation)).toEqual({
      from: 17,
      to: 22,
      insert: citation,
      anchor: 17 + citation.length,
    });
  });

  it("inserts on a new paragraph when on line 1 with title in commit mode, and at cursor otherwise", () => {
    const citation = `![screenshot](asset:${SHA_A}.png)`;
    // Commit mode on line 1 with title text -> new paragraph below line 1
    expect(citationInsertEdit("Fix sidebar layout", { from: 18, to: 18 }, citation, true)).toEqual({
      from: 18,
      to: 18,
      insert: `\n\n${citation}`,
      anchor: 20 + citation.length,
    });
    // Commit mode on line 1 when body already exists -> inserts right after line 1
    expect(citationInsertEdit("Fix layout\n\nExisting details", { from: 4, to: 4 }, citation, true)).toEqual({
      from: 10,
      to: 10,
      insert: `\n\n${citation}`,
      anchor: 12 + citation.length,
    });
    // Commit mode in body -> inserts right at cursor
    expect(citationInsertEdit("Fix layout\n\nSee ", { from: 16, to: 16 }, citation, true)).toEqual({
      from: 16,
      to: 16,
      insert: citation,
      anchor: 16 + citation.length,
    });
    // Reject/note mode -> always inserts at cursor
    expect(citationInsertEdit("Still misaligned in ", { from: 20, to: 20 }, citation, false)).toEqual({
      from: 20,
      to: 20,
      insert: citation,
      anchor: 20 + citation.length,
    });
  });
});

describe("buildAttachmentCandidates & promptChipAttachments", () => {
  const currentIssue = makeIssue("i-cur001", {
    title: "Current issue",
    updatedAt: "2026-11-28T10:00:00.000Z",
    attachments: [
      { sha: SHA_B, ext: "png", caption: "before" },
      { sha: SHA_C, ext: "png", caption: "after" },
    ],
  });
  const otherIssue = makeIssue("i-oth002", {
    title: "Toolbar overflow",
    updatedAt: "2026-11-28T12:00:00.000Z",
    attachments: [{ sha: SHA_D, ext: "jpg", caption: "toolbar" }],
  });
  const byId = new Map<string, Issue>([
    [currentIssue.id, currentIssue],
    [otherIssue.id, otherIssue],
  ]);

  it("ranks pending first, then current issue (newest/after first), then other issues", () => {
    const candidates = buildAttachmentCandidates(
      currentIssue.id,
      byId,
      [{ sha: SHA_A, ext: "png", caption: "screenshot", previewUrl: "blob:local" }],
      "",
    );
    expect(candidates.map((c) => [c.source, c.label, c.sha])).toEqual([
      ["pending", "screenshot", SHA_A],
      ["current", "after", SHA_C],
      ["current", "before", SHA_B],
      ["other", "toolbar", SHA_D],
    ]);
  });

  it("fuzzy matches by caption, issue id, or issue title and deduplicates by sha.ext", () => {
    const byCaption = buildAttachmentCandidates(currentIssue.id, byId, [], "aft");
    expect(byCaption[0]?.label).toBe("after");

    const byIssueId = buildAttachmentCandidates(currentIssue.id, byId, [], "oth002");
    expect(byIssueId.map((c) => c.issueId)).toEqual(["i-oth002"]);

    // Duplicate SHA in pending overrides current issue cleanly
    const deduped = buildAttachmentCandidates(
      currentIssue.id,
      byId,
      [{ sha: SHA_C, ext: "png", caption: "after" }],
      "",
    );
    expect(deduped.filter((c) => c.sha === SHA_C)).toHaveLength(1);
    expect(deduped[0]?.source).toBe("pending");
  });

  it("builds chip strip from pending and current issue attachments only", () => {
    const chips = promptChipAttachments(currentIssue.id, byId, [{ sha: SHA_A, ext: "png", caption: "screenshot" }]);
    expect(chips.map((c) => c.label)).toEqual(["screenshot", "after", "before"]);
  });
});
