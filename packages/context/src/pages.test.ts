import { describe, expect, it } from "vitest";
import { keptTitle, keptUrl } from "./pages";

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
});
