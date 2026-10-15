import { describe, expect, it } from "vitest";
import { imageRef, imagesIn, withoutImages } from "./imagerefs";

const sha = "a".repeat(64);
const other = "b".repeat(64);

describe("pictures in text", () => {
  it("are markdown images of the asset store, read back each once", () => {
    const text = `before ${imageRef({ sha, ext: "png" })} after\n![x](asset:${other}.jpg) ${imageRef({ sha, ext: "png" })}`;
    expect(imageRef({ sha, ext: "png" })).toBe(`![](asset:${sha}.png)`);
    expect(imagesIn(text)).toEqual([
      { kind: "image", sha, ext: "png" },
      { kind: "image", sha: other, ext: "jpg" },
    ]);
    expect(withoutImages(`see ${imageRef({ sha, ext: "png" })}`)).toBe("see ");
  });
  it("aren't other images or links", () => {
    expect(imagesIn("![](https://example.com/a.png) [a](asset:zz.png) ![](asset:short.png)")).toEqual([]);
  });
});
