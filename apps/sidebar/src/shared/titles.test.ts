import { describe, expect, it } from "vitest";
import { bodyOf, picturesName, renaming, titleOf, withBody } from "./titles";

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

describe("a named thread's notes, edited apart from its name", () => {
  const e = (text: string) =>
    ({ text, attachments: [], title: "Groceries" }) as unknown as Parameters<typeof withBody>[0];
  it("keep the name line as written, a blank line, then the notes", () => {
    expect(withBody(e("# Groceries\n\nold notes"), "  one shop on Saturday\n- oat milk ")).toBe(
      "# Groceries\n\none shop on Saturday\n- oat milk",
    );
  });
  it("with no notes, just the name", () => {
    expect(withBody(e("Groceries\n\nold"), "  ")).toBe("Groceries");
  });
});

describe("a name apart from the text (title, docs/outliner.md)", () => {
  const e = (text: string, title?: string) =>
    ({ id: "E", text, attachments: [], ...(title ? { title } : {}) }) as unknown as Parameters<typeof withBody>[0];
  it("a name that is the first line: the line stays out of the body", () => {
    expect(titleOf(e("Gym\n\nlegs on friday", "Gym"))).toBe("Gym");
    expect(bodyOf(e("Gym\n\nlegs on friday", "Gym"))).toBe("legs on friday");
  });
  it("a name that isn't: the whole text is the body, and editing it keeps no line back", () => {
    const named = e("Maybe the drift is the cost of switching\nmore on this", "Drift");
    expect(titleOf(named)).toBe("Drift");
    expect(bodyOf(named)).toBe("Maybe the drift is the cost of switching\nmore on this");
    expect(withBody(named, "rewritten")).toBe("rewritten");
  });
  it("no name said: the whole text is its document, and its first line labels it", () => {
    expect(titleOf(e("Gym\n\nlegs on friday"))).toBe("Gym");
    expect(bodyOf(e("Gym\n\nlegs on friday"))).toBe("Gym\n\nlegs on friday");
    expect(withBody(e("Gym"), "Gym, legs on friday")).toBe("Gym, legs on friday");
  });
  it("renaming: the first line too where it's the name, so the phone follows", () => {
    expect(renaming(e("Gym\n\nlegs", "Gym"), "Fitness")).toEqual([
      { type: "title", data: { entry: "E", title: "Fitness" } },
      { type: "edit", data: { entry: "E", text: "Fitness\n\nlegs" } },
    ]);
    expect(renaming(e("Gym"), "Fitness")).toHaveLength(1);
    expect(renaming(e("Blog\n\nnotes"), "Blog outline")).toHaveLength(1);
    expect(renaming(e("a thought\nthat goes on", "Thought"), "Idea")).toEqual([
      { type: "title", data: { entry: "E", title: "Idea" } },
    ]);
    expect(renaming(e("Gym", "Gym"), "Gym")).toHaveLength(1);
  });
});
