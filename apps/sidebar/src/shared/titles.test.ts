import { describe, expect, it } from "vitest";
import { picturesName, withBody } from "./titles";

const photo = { ext: "jpg" };
const sketch = { ext: "png" };

describe("an entry with no words is named by its pictures, as the phone names it", () => {
  it("one kind", () => {
    expect(picturesName([photo])).toBe("Photo");
    expect(picturesName([sketch])).toBe("Sketch");
    expect(picturesName([photo, photo])).toBe("2 photos");
    expect(picturesName([sketch, sketch, sketch])).toBe("3 sketches");
  });

  it("both: photos first, then a sketch or N sketches", () => {
    expect(picturesName([sketch, photo])).toBe("Photo and a sketch");
    expect(picturesName([photo, photo, sketch])).toBe("2 photos and a sketch");
    expect(picturesName([photo, sketch, sketch])).toBe("Photo and 2 sketches");
    expect(picturesName([photo, photo, sketch, sketch])).toBe("2 photos and 2 sketches");
  });

  it("nothing at all", () => {
    expect(picturesName([])).toBe("Nothing");
  });
});

describe("a thread's notes, edited apart from its name", () => {
  const e = (text: string) => ({ text, attachments: [] }) as unknown as Parameters<typeof withBody>[0];
  it("keep the name line as written, a blank line, then the notes", () => {
    expect(withBody(e("# Groceries\n\nold notes"), "  one shop on Saturday\n- oat milk ")).toBe(
      "# Groceries\n\none shop on Saturday\n- oat milk",
    );
  });
  it("with no notes, just the name", () => {
    expect(withBody(e("Groceries\n\nold"), "  ")).toBe("Groceries");
  });
});
