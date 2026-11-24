import { describe, expect, it } from "vitest";
import { type Model, type Draft } from "../shared/model";
import { offered } from "./recent";
import { localModel } from "$shared/livestore/local";

const NOW = Date.UTC(2026, 9, 2, 15);
function model(drafts: Draft[]): Model {
  const m = localModel();
  drafts.forEach((d, i) => {
    const at = new Date(NOW - (drafts.length - i) * 60_000).toISOString();
    m.apply({ id: `E${String(i).padStart(25, "0")}`, at, actor: "you", device: "test", ...d });
  });
  return m;
}
const thread = (entry: string, text: string, parent?: string): Draft[] => [
  { type: "create", data: { entry, text } },
  { type: "open", data: { entry } },
  ...(parent ? [{ type: "file" as const, data: { entry, thread: parent } }] : []),
];

describe("the threads offered to a session with none", () => {
  it("are Recent's, the latest first, private ones left out, two of one name told apart", () => {
    const m = model([
      ...thread("HOME", "Home"),
      ...thread("WORK", "Work"),
      ...thread("G1", "Groceries", "HOME"),
      ...thread("G2", "Groceries", "WORK"),
      ...thread("SECRET", "Secret"),
      { type: "private", data: { thread: "SECRET", on: true } },
    ]);
    const list = offered(m, NOW);
    expect(list.map((o) => o.thread)).not.toContain("SECRET");
    expect(list[0]?.thread).toBe("WORK"); // filing Groceries in it was the last thing done
    expect(list.filter((o) => o.title === "Groceries").map((o) => o.says)).toEqual([
      expect.stringContaining("in Work"),
      expect.stringContaining("in Home"),
    ]);
    expect(list.find((o) => o.thread === "HOME")?.says).toBeUndefined();
  });
});
