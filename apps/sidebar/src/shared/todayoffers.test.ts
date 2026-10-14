import { describe, expect, it } from "vitest";
import { plannableFor } from "./todayoffers";

const items = [
  { id: "b", name: "Make partner breakfast" },
  { id: "p", name: "Blog post" },
  { id: "e", name: "Email" },
];
const names = (line: string) => plannableFor(line, items).map((o) => o.name);

describe(":today's offers", () => {
  it("offers everything, as it comes, before a name is typed", () => {
    expect(names("today ")).toEqual(["Make partner breakfast", "Blog post", "Email"]);
  });
  it("ranks what's typed fuzzily, and word by word once there's a space", () => {
    expect(names("today blg")).toEqual(["Blog post"]);
    expect(names("today partner br")).toEqual(["Make partner breakfast"]);
    expect(names("today b p")).toEqual(["Blog post"]);
  });
  it("puts the name in place, ready for a length", () => {
    expect(plannableFor("today blg", items)[0]?.line).toBe("today Blog post ");
  });
  it("offers nothing once the name is one of them, or details follow it", () => {
    expect(names("today blog post")).toEqual([]);
    expect(names("today blog 1h")).toEqual([]);
    expect(names("today blog 1h with email")).toEqual([]);
  });
});
