import { describe, expect, it } from "vitest";

import { extractMarkdownWorkspaceImages, renderMarkdown, workspaceImageKey } from "./markdown";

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

  it("extracts unique workspace and absolute host image paths across nested markdown", () => {
    const md = [
      "- ![after](/tmp/after.png)",
      "> ![same](/tmp/after.png)",
      "![file](file:///tmp/shot.png)",
      "![rel](docs/diagram.png)",
      "![web](https://example.com/pic.png)",
    ].join("\n\n");
    expect(extractMarkdownWorkspaceImages(md, "/repo")).toEqual([
      { key: workspaceImageKey("/tmp/after.png"), path: "/tmp/after.png" },
      { key: workspaceImageKey("/tmp/shot.png"), path: "/tmp/shot.png" },
      { key: workspaceImageKey("/repo/docs/diagram.png", true), path: "/repo/docs/diagram.png", relative: true },
    ]);
  });

  it("renders signed asset URLs for workspace images and falls back cleanly while loading or failing", () => {
    const key = workspaceImageKey("/tmp/after.png");
    const loading = renderMarkdown("![after](/tmp/after.png)");
    expect(loading).not.toMatch(/<img/);
    expect(loading).toMatch(/class="md-img-loading"/);

    const signed = renderMarkdown("![after](/tmp/after.png#v1)", {
      resolveImage: (k) =>
        k === key ? { _tag: "Success", url: "http://127.0.0.1:13773/api/assets/tok/after.png" } : undefined,
    });
    expect(signed).toMatch(/<img src="http:\/\/127\.0\.0\.1:13773\/api\/assets\/tok\/after\.png#v1" alt="after"/);
    expect(signed).toMatch(/data-lightbox-src="http:\/\/127\.0\.0\.1:13773\/api\/assets\/tok\/after\.png#v1"/);

    const failed = renderMarkdown("![after](/tmp/after.png)", {
      resolveImage: () => ({ _tag: "Failure" }),
    });
    expect(failed).not.toMatch(/<img/);
    expect(failed).toMatch(/class="md-img-fallback"/);
    expect(failed).toMatch(/Image unavailable: after/);
  });

  it("renders safe direct images and blocks unsafe image schemes", () => {
    const ok = renderMarkdown("![ok](https://example.com/a.png) ![proto](//cdn.example.com/b.png)");
    expect(ok).toMatch(/src="https:\/\/example\.com\/a\.png"/);
    expect(ok).toMatch(/src="https:\/\/cdn\.example\.com\/b\.png"/);

    const blocked = renderMarkdown(
      "![svg](data:image/svg+xml,<svg/>) ![home](~/secret.png) ![js](javascript:alert(1))",
    );
    expect(blocked).not.toMatch(/<img/);
    expect(blocked).not.toMatch(/javascript:|svg\+xml/);
  });

  it("swaps runtime-failed image URLs to unavailable fallback", () => {
    const url = "https://example.com/missing.png";
    const html = renderMarkdown(`![shot](${url})`, { isFailedUrl: (u) => u === url });
    expect(html).not.toMatch(/<img/);
    expect(html).toMatch(/Image unavailable: shot/);
  });

  it("renders inline and display KaTeX math without mangling underscores or currency", () => {
    const html = renderMarkdown("Inline $a_1 + b_2$ and price $5 and $10.\n\n$$\\frac{1}{2}$$");
    expect(html).toContain("katex");
    expect(html).toContain("katex-display");
    expect(html).not.toContain("<em>");
    expect(html).toContain("$5 and $10");
  });

  it("resolves issue asset:<sha>.<ext> citations to clickable lightbox images and falls back safely", () => {
    const sha = "a".repeat(64);
    const md = `Still misaligned in ![after](asset:${sha}.png)`;
    const resolved = renderMarkdown(md, {
      resolveAssetUrl: (addr) => `http://127.0.0.1:9330/issues/assets/${addr.slice("asset:".length)}`,
    });
    expect(resolved).toMatch(
      new RegExp(`<img src="http://127\\.0\\.0\\.1:9330/issues/assets/${sha}\\.png" alt="after"`),
    );
    expect(resolved).toMatch(new RegExp(`data-lightbox-src="http://127\\.0\\.0\\.1:9330/issues/assets/${sha}\\.png"`));

    const relative = renderMarkdown(md, {
      resolveAssetUrl: (addr) => `/issues/assets/${addr.slice("asset:".length)}`,
    });
    expect(relative).toMatch(new RegExp(`<img src="/issues/assets/${sha}\\.png" alt="after"`));

    const unsafe = renderMarkdown(md, {
      resolveAssetUrl: () => "javascript:alert(1)",
    });
    expect(unsafe).not.toMatch(/<img/);
    expect(unsafe).toMatch(/Image unavailable: after/);

    const missing = renderMarkdown(md);
    expect(missing).not.toMatch(/<img/);
    expect(missing).toMatch(/Image unavailable: after/);
  });

  it("renders #ctx-xxxxxx (and legacy #i-xxxxxx) issue references as clickable chips while skipping code and links", () => {
    const md = [
      "Depends on #ctx-fc7c52 and (#i-deadbe).",
      "Literal `#ctx-fc7c52`, [link #ctx-fc7c52](https://example.com), and https://example.com/#ctx-fc7c52.",
      "```",
      "#ctx-fc7c52",
      "```",
    ].join("\n\n");
    const html = renderMarkdown(md, {
      resolveIssue: (id) =>
        id === "ctx-fc7c52"
          ? { id: "ctx-fc7c52", title: 'Hash <refs> "test"', status: "in_progress", app: "agents" }
          : undefined,
    });
    expect(html).toContain('data-issue-ref="ctx-fc7c52"');
    expect(html).toContain('data-issue-status="in_progress"');
    expect(html).toContain('<span class="md-issue-ref-title">Hash &#60;refs&#62; &#34;test&#34;</span>');
    expect(html).toContain('data-issue-ref="ctx-deadbe"');
    expect(html).toContain('data-issue-status="unknown"');
    // Only the two prose references should become buttons; code/link/URL copies remain plain text
    expect(html.match(/class="md-issue-ref"/g)).toHaveLength(2);
    expect(html).toContain("<code>#ctx-fc7c52</code>");
  });
});
