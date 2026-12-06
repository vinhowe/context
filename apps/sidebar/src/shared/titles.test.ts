import { describe, expect, it } from "vitest";
import {
  bodyOf,
  editableText,
  headingTitle,
  picturesName,
  renaming,
  textEditDrafts,
  titleOf,
  unnaming,
  withBody,
} from "./titles";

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
    expect(renaming(e("# Old\n\nnotes", "Old"), "New")).toEqual([
      { type: "title", data: { entry: "E", title: "New" } },
      { type: "edit", data: { entry: "E", text: "# New\n\nnotes" } },
    ]);
  });

  it("headingTitle: single `# ` on line 1 names an entry; `##` and `#tag` do not", () => {
    expect(headingTitle("# Ideas")).toBe("Ideas");
    expect(headingTitle("# Ideas\nrough notes")).toBe("Ideas");
    expect(headingTitle("\n#   Spaced title  \n\nbody")).toBe("Spaced title");
    expect(headingTitle("## Subheading")).toBeNull();
    expect(headingTitle("### H3")).toBeNull();
    expect(headingTitle("#tag note")).toBeNull();
    expect(headingTitle("#   ")).toBeNull();
    expect(headingTitle("plain line\n# not line 1")).toBeNull();
  });

  it("editableText: prefixes `# ` on titled non-buffer entries for unified in-text editing", () => {
    expect(editableText(e("plain bullet"))).toBe("plain bullet");
    expect(editableText(e("# Ideas\nnotes", "Ideas"))).toBe("# Ideas\nnotes");
    expect(editableText(e("Context app", "Context app"))).toBe("# Context app");
    expect(editableText(e("Context app\n\nnotes", "Context app"))).toBe("# Context app\n\nnotes");
    expect(editableText(e("a thought\nmore", "Thought"))).toBe("# Thought\n\na thought\nmore");
    expect(editableText(e("Sat, Dec 5", "Sat, Dec 5"), true)).toBe("Sat, Dec 5");
  });

  it("textEditDrafts: promotes, renames, and demotes via `# Title` in text", () => {
    expect(textEditDrafts(e("ideas"), "# Ideas\nsome notes", { syncTitle: true })).toEqual([
      { type: "edit", data: { entry: "E", text: "# Ideas\nsome notes" } },
      { type: "title", data: { entry: "E", title: "Ideas" } },
    ]);
    expect(textEditDrafts(e("# Ideas\nnotes", "Ideas"), "# Context Ideas\nnotes", { syncTitle: true })).toEqual([
      { type: "edit", data: { entry: "E", text: "# Context Ideas\nnotes" } },
      { type: "title", data: { entry: "E", title: "Context Ideas" } },
    ]);
    expect(textEditDrafts(e("# Ideas\nnotes", "Ideas"), "Ideas\nnotes", { syncTitle: true })).toEqual([
      { type: "edit", data: { entry: "E", text: "Ideas\nnotes" } },
      { type: "title", data: { entry: "E", title: null } },
    ]);
    // Deleting `# ` from a legacy thread whose stored text had no `# ` only clears the title.
    expect(textEditDrafts(e("Context app", "Context app"), "Context app", { syncTitle: true })).toEqual([
      { type: "title", data: { entry: "E", title: null } },
    ]);
    // Notes-only edits (`syncTitle: false`) never strip a legacy title, but still sync `# Title`.
    expect(textEditDrafts(e("Context app\n\nold", "Context app"), "Context app\n\nnew")).toEqual([
      { type: "edit", data: { entry: "E", text: "Context app\n\nnew" } },
    ]);
    expect(textEditDrafts(e("rough notes"), "# Ideas\n\nrough notes")).toEqual([
      { type: "edit", data: { entry: "E", text: "# Ideas\n\nrough notes" } },
      { type: "title", data: { entry: "E", title: "Ideas" } },
    ]);
    // Date buffers never get their title mutated by text edits.
    expect(textEditDrafts(e("notes", "Today"), "# Not a rename", { syncTitle: true, isBuffer: true })).toEqual([
      { type: "edit", data: { entry: "E", text: "# Not a rename" } },
    ]);
  });

  it("unnaming: clears title and strips leading `# ` without losing text", () => {
    expect(unnaming(e("# Ideas\nnotes", "Ideas"))).toEqual([
      { type: "title", data: { entry: "E", title: null } },
      { type: "edit", data: { entry: "E", text: "Ideas\nnotes" } },
    ]);
    expect(unnaming(e("Context app", "Context app"))).toEqual([{ type: "title", data: { entry: "E", title: null } }]);
  });
});
