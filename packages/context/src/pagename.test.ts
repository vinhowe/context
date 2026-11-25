import { describe, expect, it } from "vitest";
import { nameFrom } from "./pagename";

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
