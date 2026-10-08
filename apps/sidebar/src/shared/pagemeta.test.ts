import { describe, expect, it } from "vitest";
import { iconOfPage, linkText, titleOfPage } from "./pagemeta";

describe("what a page says about itself", () => {
  it("its title, entities decoded and spaces tidied", () => {
    expect(titleOfPage("<head><title>\n  Tom &amp; Jerry&#39;s   page </title></head>")).toBe("Tom & Jerry's page");
  });

  it("else its og: or twitter: title", () => {
    expect(titleOfPage(`<meta property="og:title" content="Shared &quot;thing&quot;">`)).toBe('Shared "thing"');
    expect(titleOfPage(`<meta name='twitter:title' content='Tweeted'>`)).toBe("Tweeted");
    expect(titleOfPage("<p>no title</p>")).toBeUndefined();
  });

  it("its icon, resolved against the page; else /favicon.ico", () => {
    const base = "https://ex.example/a/b";
    expect(iconOfPage(`<link rel="shortcut icon" href="/i/f.png">`, base)).toBe("https://ex.example/i/f.png");
    expect(iconOfPage(`<link rel="stylesheet" href="s.css">`, base)).toBe("https://ex.example/favicon.ico");
  });

  it("a title made safe for a link's brackets", () => {
    expect(linkText("[draft] notes")).toBe("\\[draft\\] notes");
  });
});
