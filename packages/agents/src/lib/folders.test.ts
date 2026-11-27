import { describe, expect, it } from "vitest";

import { Nav } from "../keys/nav.svelte";
import type { PickerItem } from "../keys/picker";
import { plain } from "./copy";
import { ADD_ROW, chooseFolder, folderRows, folderSource, targetPath } from "./folders";
import type { FolderListing } from "./t3";

const entry = (directory: string, name: string) => ({ name, fullPath: `${directory}/${name}` });

/** A fake server: `~/` is /home/me, which holds dev/ and docs/; dev/ holds t3code/. */
const TREE: Record<string, string[]> = {
  "/home/me": ["dev", "docs", ".config"],
  "/home/me/dev": ["t3code", "other"],
  "/home/me/dev/t3code": [],
  "/home/me/docs": [],
};
function resolve(directoryPath: string): string {
  return directoryPath.replace(/^~/, "/home/me").replace(/(.)\/$/, "$1");
}
function listing(directoryPath: string): FolderListing {
  const directory = resolve(directoryPath);
  const names = TREE[directory];
  if (!names) return { directory: null, entries: [], status: "failed" };
  return { directory, entries: names.map((name) => entry(directory, name)), status: "ready" };
}
const projects = [
  { id: "p1", title: "t3code", workspaceRoot: "/home/me/dev/t3code" },
  { id: "p2", title: "old", workspaceRoot: "/home/me/docs", archivedAt: "2026-01-01T00:00:00Z" },
];

const labels = (query: string) =>
  folderRows(query, listing(query.replace(/[^/]*$/, "")), projects).map((row) => plain(row.item.label));
/** A row's item with its text as plain strings, data and catalog copy alike. */
const flat = (row: { item: PickerItem }) => ({
  value: row.item.value,
  label: plain(row.item.label),
  detail: row.item.detail === undefined ? undefined : plain(row.item.detail),
});

describe("folderRows", () => {
  it("lists the folder's subfolders after the add row and the parent row", () => {
    expect(labels("~/dev/")).toEqual(["Add ~/dev", "..", "t3code/", "other/"]);
  });

  it("hides dot folders unless the filter starts with a dot", () => {
    expect(labels("~/")).not.toContain(".config/");
    expect(labels("~/.c")).toContain(".config/");
  });

  it("filters by what follows the last separator", () => {
    expect(labels("~/do")).toEqual(["Add ~/do", "docs/"]);
  });

  it("names a folder that is already a project, archived or not", () => {
    const rows = folderRows("~/dev/t3code/", listing("~/dev/t3code/"), projects);
    expect(flat(rows[0]!).label).toBe("Open t3code");
    expect(flat(rows[0]!).detail).toBe("already a project");
    const archived = folderRows("~/docs/", listing("~/docs/"), projects);
    expect(flat(archived[0]!).detail).toBe("archived project: restores it");
  });

  it("says when adding creates the folder", () => {
    const rows = folderRows("~/dev/newthing", listing("~/dev/"), projects);
    expect(flat(rows[0]!)).toMatchObject({
      value: `${ADD_ROW}/home/me/dev/newthing`,
      detail: "creates the folder",
    });
  });

  it("offers nothing for a query that is not a path", () => {
    expect(folderRows("dev", listing("~/"), projects)).toEqual([]);
  });
});

describe("targetPath and chooseFolder", () => {
  it("resolves against the listed folder once the server answers", () => {
    expect(targetPath("~/dev/t3", listing("~/dev/"))).toBe("/home/me/dev/t3");
    expect(targetPath("~/dev/", listing("~/dev/"))).toBe("/home/me/dev");
  });

  it("falls back to the typed path while unlisted", () => {
    expect(targetPath("~/nope/x", { directory: null, entries: [], status: "loading" })).toBe("~/nope/x");
  });

  it("finds the project a path already belongs to", () => {
    expect(chooseFolder("/home/me/dev/t3code/", projects)).toMatchObject({ type: "existing" });
    expect(chooseFolder("/home/me/dev/x", projects)).toEqual({
      type: "new",
      path: "/home/me/dev/x",
    });
  });
});

describe("folderSource in the picker", () => {
  const open = (list: (directoryPath: string) => FolderListing = listing) => {
    const nav = new Nav();
    const picked: string[] = [];
    nav.openPicker({
      title: "Add project",
      items: [],
      query: "~/",
      source: folderSource({ listing: list, projects: () => projects }),
      onPick: (value) => void picked.push(value),
    });
    const type = (text: string) => {
      for (const char of text) nav.pickerKey(char, false);
    };
    return { nav, picked, type };
  };

  it("goes into the best folder on Enter, then adds the folder on Enter", () => {
    const { nav, picked, type } = open();
    type("dv");
    nav.pickerKey("<CR>", false);
    expect(nav.picker!.query).toBe("~/dev/");
    type("t3");
    nav.pickerKey("<CR>", false);
    expect(nav.picker!.query).toBe("~/dev/t3code/");
    nav.pickerKey("<CR>", false);
    expect(picked).toEqual([`${ADD_ROW}/home/me/dev/t3code`]);
  });

  it("completes like a shell on Tab", () => {
    const { nav, type } = open();
    type("de");
    nav.pickerKey("<Tab>", false);
    expect(nav.picker!.query).toBe("~/dev/"); // the only match: goes in
    nav.pickerKey("<Tab>", false); // nothing typed, two subfolders: stays
    expect(nav.picker!.query).toBe("~/dev/");
    type("o"); // matches "other" and, fuzzily, "t3code"
    nav.pickerKey("<Tab>", false);
    expect(nav.picker!.query).toBe("~/dev/other/");
  });

  it("completes the common prefix before going into the folder the query landed on", () => {
    const { nav, type } = open((directoryPath) =>
      directoryPath === "~/"
        ? {
            directory: "/home/me",
            entries: [entry("/home/me", "alpha-one"), entry("/home/me", "alpha-two")],
            status: "ready",
          }
        : listing(directoryPath),
    );
    type("al");
    nav.pickerKey("<Tab>", false);
    expect(nav.picker!.query).toBe("~/alpha-");
    nav.pickerKey("<Down>", false); // moved to alpha-two: Tab goes into it
    nav.pickerKey("<Tab>", false);
    expect(nav.picker!.query).toBe("~/alpha-two/");
  });

  it("goes up from home to its parent", () => {
    const { nav } = open();
    expect(plain(nav.pickerMatches()[1]!.item.label)).toBe("..");
    nav.pickerKey("<Down>", false);
    nav.pickerKey("<CR>", false);
    expect(nav.picker!.query).toBe("/home/");
  });

  it("goes up from the parent row", () => {
    const { nav } = open();
    nav.openPicker({ ...nav.picker!, query: "~/dev/" });
    nav.pickerKey("<Down>", false);
    nav.pickerKey("<CR>", false);
    expect(nav.picker!.query).toBe("~/");
  });

  it("holds Enter on the add row while the folder is still listing", () => {
    const { nav, picked } = open(() => ({ directory: null, entries: [], status: "loading" }));
    nav.pickerKey("<CR>", false);
    expect(picked).toEqual([]);
    expect(nav.picker).not.toBeNull();
  });
});
