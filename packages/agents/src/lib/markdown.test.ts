import { describe, expect, it } from "vitest";

import { renderMarkdown } from "./markdown";

describe("renderMarkdown", () => {
  it("never renders a script link or raw HTML from the agent", () => {
    const html = renderMarkdown(
      "[x](javascript:alert(1)) [y]( JavaScript:alert(1)) [z](data:text/html,hi) <img src=x>",
    );
    expect(html).not.toMatch(/javascript:|data:/i);
    expect(html).not.toMatch(/<img|<a/);
  });

  it("keeps web, mail and relative links, opening outside the app", () => {
    expect(renderMarkdown("[a](mailto:me@example.com) [b](./notes.md)")).toMatch(
      /href="mailto:me@example.com".*href=".\/notes.md"/,
    );
    expect(renderMarkdown("[docs](https://example.com)")).toMatch(
      /<a href="https:\/\/example.com" target="_blank" rel="noreferrer noopener">docs<\/a>/,
    );
  });
});
