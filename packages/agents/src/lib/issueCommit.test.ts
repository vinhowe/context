import { describe, expect, it } from "vitest";

import { formatIssueCommitText, parseIssueCommitText } from "./issueCommit";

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
