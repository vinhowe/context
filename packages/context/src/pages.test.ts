import { describe, expect, it } from "vitest";
import { keptTitle, keptUrl, nameFrom, rampHere } from "./pages";

describe("pages worth keeping a link to", () => {
  it("a video or short, a post, by what says which it is", () => {
    expect(keptUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s&list=PL1")).toBe(
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    );
    expect(keptUrl("https://youtu.be/dQw4w9WgXcQ?si=abc")).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    expect(keptUrl("https://m.youtube.com/shorts/aBc-12_x")).toBe("https://www.youtube.com/shorts/aBc-12_x");
    expect(keptUrl("https://twitter.com/DarioAmodei/status/1834/photo/1?s=20")).toBe(
      "https://x.com/DarioAmodei/status/1834",
    );
  });

  it("not a feed, a profile or search", () => {
    expect(
      [
        "https://x.com/home",
        "https://x.com/DarioAmodei",
        "https://www.youtube.com/",
        "https://www.youtube.com/results?search_query=a",
      ].map(keptUrl),
    ).toEqual([null, null, null, null]);
  });

  it("titles without the site's name and unread count; none until the page says its own", () => {
    expect(keptTitle("(3) Never Gonna Give You Up - YouTube")).toBe("Never Gonna Give You Up");
    expect(keptTitle('Dario Amodei on X: "Machines of loving grace" / X')).toBe(
      'Dario Amodei on X: "Machines of loving grace"',
    );
    expect([keptTitle("YouTube"), keptTitle("(1) X")]).toEqual([null, null]);
  });

  it("Instagram's posts, reels (the reels feed's too), videos and stories, not its feed or profiles", () => {
    expect(
      [
        "https://www.instagram.com/p/DAbc_12-x/?igsh=xyz",
        "https://www.instagram.com/reels/C9xYz/",
        "https://www.instagram.com/natgeo/reel/C9xYz/",
        "https://www.instagram.com/stories/natgeo/3456789/",
        "https://www.instagram.com/",
        "https://www.instagram.com/natgeo/",
      ].map(keptUrl),
    ).toEqual([
      "https://www.instagram.com/p/DAbc_12-x/",
      "https://www.instagram.com/reel/C9xYz/",
      "https://www.instagram.com/reel/C9xYz/",
      "https://www.instagram.com/stories/natgeo/3456789/",
      null,
      null,
    ]);
    expect([keptTitle('National Geographic on Instagram: "Lions at dawn"'), keptTitle("Instagram")]).toEqual([
      'National Geographic on Instagram: "Lions at dawn"',
      null,
    ]);
  });

  it("the pages the off-ramp stands in front of: any of the sites', but a video or a post", () => {
    const ramped = [
      "https://x.com/home",
      "https://twitter.com/",
      "https://x.com/DarioAmodei",
      "https://www.youtube.com/",
      "https://www.youtube.com/feed/subscriptions",
      "https://www.youtube.com/results?search_query=a",
      "https://www.instagram.com/natgeo/",
      "https://www.linkedin.com/feed/",
      "https://news.ycombinator.com/",
    ];
    const not = ["https://www.youtube.com/watch?v=a", "https://x.com/DarioAmodei/status/1834", "https://example.com/"];
    expect([...ramped, ...not].map(rampHere)).toEqual([...ramped.map(() => true), ...not.map(() => false)]);
  });
});

describe("a name for a page that hasn't said its own", () => {
  it("who it's by and its first words, as Instagram's titles say them", () => {
    expect(
      nameFrom("https://www.instagram.com/p/DeLo/", { by: "alpine.lab", words: "  Sunrise over\nthe ridge " }),
    ).toBe('alpine.lab on Instagram: "Sunrise over the ridge"');
    const long = "word ".repeat(40);
    expect(nameFrom("https://www.instagram.com/reel/C9/", { by: "a", words: long })).toMatch(
      /^a on Instagram: ".{1,100}…"$/,
    );
  });

  it("else what it is and who by, from its address; never the address", () => {
    expect([
      nameFrom("https://www.instagram.com/p/DeLo/", {}),
      nameFrom("https://www.instagram.com/reel/C9/", { by: "natgeo" }),
      nameFrom("https://www.instagram.com/stories/natgeo/345/", {}),
      nameFrom("https://x.com/DarioAmodei/status/1834", {}),
      nameFrom("https://www.youtube.com/shorts/aBc", {}),
    ]).toEqual([
      "Instagram post",
      "Instagram reel by @natgeo",
      "@natgeo's story",
      "@DarioAmodei's post on X",
      "YouTube short",
    ]);
  });
});
