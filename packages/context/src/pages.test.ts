import { describe, expect, it } from "vitest";
import { keptTitle, keptUrl, rampHere } from "./pages";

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
      "https://rag.example.test/",
    ];
    const not = [
      "https://www.youtube.com/watch?v=a",
      "https://x.com/DarioAmodei/status/1834",
      "https://news.ycombinator.com/",
      "https://example.com/",
    ];
    expect([...ramped, ...not].map(rampHere)).toEqual([...ramped.map(() => true), ...not.map(() => false)]);
  });
});
