import { describe, expect, it } from "vitest";

import { formatIssueCommitText, mentionKeyAction, mentionReplacement, parseIssueCommitText } from "./issueCommit";

describe("parseIssueCommitText", () => {
  it("parses empty and whitespace-only input", () => {
    expect(parseIssueCommitText("")).toEqual({ title: "", body: "" });
    expect(parseIssueCommitText("   \n\n  \t  ")).toEqual({ title: "", body: "" });
  });

  it("parses a single-line title", () => {
    expect(parseIssueCommitText("Fix zoom jitter")).toEqual({ title: "Fix zoom jitter", body: "" });
    expect(parseIssueCommitText("  Fix zoom jitter  \n\n  ")).toEqual({ title: "Fix zoom jitter", body: "" });
  });

  it("splits git-commit blank-line separated title and body", () => {
    expect(parseIssueCommitText("Fix zoom jitter\n\nDetails line 1\nDetails line 2\n")).toEqual({
      title: "Fix zoom jitter",
      body: "Details line 1\nDetails line 2",
    });
  });

  it("splits single-newline separated title and body cleanly", () => {
    expect(parseIssueCommitText("Fix zoom jitter\nDetails right below")).toEqual({
      title: "Fix zoom jitter",
      body: "Details right below",
    });
  });

  it("skips leading blank lines before title and preserves body indentation", () => {
    expect(parseIssueCommitText("\n\n  Title here  \n\n\n  - nested item\n    - deeper\n\n")).toEqual({
      title: "Title here",
      body: "  - nested item\n    - deeper",
    });
  });

  it("handles CRLF line endings", () => {
    expect(parseIssueCommitText("Title\r\n\r\nLine 1\r\nLine 2\r\n")).toEqual({
      title: "Title",
      body: "Line 1\nLine 2",
    });
  });
});

describe("formatIssueCommitText", () => {
  it("round-trips title-only and title+body cleanly", () => {
    expect(formatIssueCommitText("Short title")).toBe("Short title");
    expect(formatIssueCommitText("  Short title  ", "   ")).toBe("Short title");
    const formatted = formatIssueCommitText("Short title", "First paragraph\n\nSecond paragraph");
    expect(formatted).toBe("Short title\n\nFirst paragraph\n\nSecond paragraph");
    expect(parseIssueCommitText(formatted)).toEqual({
      title: "Short title",
      body: "First paragraph\n\nSecond paragraph",
    });
  });
});

describe("mentionKeyAction & mentionReplacement", () => {
  it("maps vim and arrow keys for the mention popup while passing Cmd+Enter through", () => {
    const base = { ctrlKey: false, metaKey: false, altKey: false };
    expect(mentionKeyAction({ ...base, key: "ArrowDown" })).toBe("next");
    expect(mentionKeyAction({ ...base, key: "ArrowUp" })).toBe("prev");
    expect(mentionKeyAction({ ...base, ctrlKey: true, key: "j" })).toBe("next");
    expect(mentionKeyAction({ ...base, ctrlKey: true, key: "n" })).toBe("next");
    expect(mentionKeyAction({ ...base, ctrlKey: true, key: "k" })).toBe("prev");
    expect(mentionKeyAction({ ...base, ctrlKey: true, key: "p" })).toBe("prev");
    expect(mentionKeyAction({ ...base, key: "Tab" })).toBe("pick");
    expect(mentionKeyAction({ ...base, key: "Enter" })).toBe("pick");
    expect(mentionKeyAction({ ...base, key: "Escape" })).toBe("dismiss");
    expect(mentionKeyAction({ ...base, ctrlKey: true, key: "[" })).toBe("dismiss");
    expect(mentionKeyAction({ ...base, metaKey: true, key: "Enter" })).toBe("pass");
    expect(mentionKeyAction({ ...base, ctrlKey: true, key: "Enter" })).toBe("pass");
  });

  it("removes leading @query at line start and inserts @mention inline mid-sentence", () => {
    expect(mentionReplacement("@can", { from: 0, to: 4, query: "can" }, "@canvas")).toEqual({
      from: 0,
      to: 4,
      insert: "",
      anchor: 0,
    });
    expect(mentionReplacement("@can Fix zoom", { from: 0, to: 4, query: "can" }, "@canvas")).toEqual({
      from: 0,
      to: 5,
      insert: "",
      anchor: 0,
    });
    expect(mentionReplacement("Sync @can", { from: 5, to: 9, query: "can" }, "@canvas")).toEqual({
      from: 5,
      to: 9,
      insert: "@canvas ",
      anchor: 13,
    });
    expect(mentionReplacement("Sync @can state", { from: 5, to: 9, query: "can" }, "@canvas")).toEqual({
      from: 5,
      to: 9,
      insert: "@canvas",
      anchor: 13,
    });
  });
});
