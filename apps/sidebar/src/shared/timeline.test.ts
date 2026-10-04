import { describe, expect, it } from "vitest";
import { Timeline } from "./timeline";
import type { Draft, Ev } from "./model";

let n = 0;
/** An event as some device made it, at a given second; ids deliberately not in time order. */
const ev = (device: string, s: number, d: Draft): Ev => ({
  id: String(999 - n++).padStart(3, "0"),
  v: 1,
  at: new Date(Date.UTC(2026, 9, 3, 9, 0, s)).toISOString(),
  actor: "you",
  device,
  ...d,
});

function view(t: Timeline) {
  const m = t.model;
  return {
    current: m.current?.id,
    texts: [...m.entries.values()].map((e) => [e.id, e.text, [...e.filings.keys()]]).sort(),
  };
}

describe("Timeline", () => {
  const laptop = [
    ev("laptop", 1, { type: "create", data: { entry: "T", text: "Thread" } }),
    // one batch: same instant, and the file has to come after the create
    ev("laptop", 2, { type: "create", data: { entry: "x", text: "note" } }),
    ev("laptop", 2, { type: "file", data: { entry: "x", thread: "T" } }),
    ev("laptop", 5, { type: "focus", data: { thread: "T" } }),
  ];
  const phone = [
    ev("phone", 3, { type: "create", data: { entry: "U", text: "Other" } }),
    ev("phone", 7, { type: "focus", data: { thread: "U" } }),
    ev("phone", 8, { type: "edit", data: { entry: "x", text: "note, edited on the phone" } }),
  ];

  it("every arrival order gives the same picture", () => {
    const inOrder = new Timeline();
    inOrder.add([...laptop, ...phone]);
    const phoneFirst = new Timeline();
    phoneFirst.add(phone);
    phoneFirst.add(laptop);
    const trickle = new Timeline();
    for (const e of [...phone].reverse()) trickle.add([e]);
    trickle.add(laptop);
    expect(view(phoneFirst)).toEqual(view(inOrder));
    expect(view(trickle)).toEqual(view(inOrder));
    expect(view(inOrder).current).toBe("U"); // the later focus wins, whichever device
    expect(inOrder.model.get("x")?.filings.has("T")).toBe(true); // the batch kept its order
  });

  it("rebuilds only when something lands before what it already had; duplicates are ignored", () => {
    const t = new Timeline();
    expect(t.add(laptop).rebuilt).toBe(false);
    expect(t.add([phone[1]!, phone[2]!]).rebuilt).toBe(false); // later: applied in place
    expect(t.add([phone[0]!]).rebuilt).toBe(true); // earlier: replayed
    expect(t.add(laptop).added).toEqual([]);
    expect(t.events.map((e) => e.at)).toEqual([...t.events.map((e) => e.at)].sort());
  });
});
