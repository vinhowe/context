import { describe, expect, it } from "vitest";
import type { Draft } from "./events";
import { Model } from "./model";
import { onIt, waiting } from "./waits";

let n = 0;
/** Each fact a minute after the one before, from noon. */
function apply(m: Model, ...drafts: Draft[]): string[] {
  return drafts.map((d) => {
    const id = `E${String(n++).padStart(4, "0")}`;
    m.apply({ id, v: 1, at: new Date(Date.UTC(2026, 9, 13, 12, n)).toISOString(), actor: "you", device: "t", ...d });
    return id;
  });
}
const thread = (m: Model, name: string): string => {
  const [id = ""] = apply(m, { type: "create", data: { entry: `T${name}`, text: name } });
  apply(m, { type: "open", data: { entry: `T${name}` } });
  return id && `T${name}`;
};
const wait = (from: string, t: string, why: "reply" | "answer" | "news" | null = "reply"): Draft => ({
  type: "wait",
  data: { from, thread: t, for: why },
});
const later = Date.UTC(2026, 9, 13, 14);
const threads = (m: Model) => waiting(m, later).map((w) => w.thread);

describe("something waiting on you", () => {
  it("a session's latest word stands, and the longest waiting comes first", () => {
    const m = new Model();
    const a = thread(m, "A");
    const b = thread(m, "B");
    apply(m, wait("s1", b), wait("s2", a), wait("s3", b, "answer"));
    // Two sessions in B: B once, since the first began waiting, and stuck if either is.
    expect(waiting(m, later)).toMatchObject([
      { thread: b, for: "answer", since: Date.UTC(2026, 9, 13, 12, n - 2) },
      { thread: a, for: "reply" },
    ]);
    apply(m, wait("s1", b, null), wait("s3", b, null));
    expect(threads(m)).toEqual([a]);
  });

  it("going to the thread ends it: a visit begun, or one of its tasks made current", () => {
    const m = new Model();
    const a = thread(m, "A");
    const b = thread(m, "B");
    const [inB = ""] = apply(m, { type: "task", data: { color: 0, from: null, name: b } });
    apply(m, { type: "focus", data: { thread: a } });
    apply(m, wait("s1", a), wait("s2", b));
    expect(threads(m)).toEqual([a, b]);
    apply(m, { type: "unfocus", data: { thread: a } }, { type: "focus", data: { thread: a } });
    expect(threads(m)).toEqual([b]);
    apply(m, { type: "task", data: { color: 1, from: null } }, { type: "back", data: { task: inB } });
    expect(threads(m)).toEqual([]);
  });

  it("half a day on, it has lapsed", () => {
    const m = new Model();
    const a = thread(m, "A");
    apply(m, wait("s1", a));
    expect(waiting(m, later + 13 * 3600_000)).toEqual([]);
  });

  it("you're on a thread while its task is current and nothing else has you: not on X, not looking elsewhere", () => {
    const m = new Model();
    const a = thread(m, "A");
    const b = thread(m, "B");
    apply(m, { type: "task", data: { color: 0, from: null, name: a } });
    const now = Date.UTC(2026, 9, 13, 12, n + 1);
    expect(onIt(m, a, now)).toBe(true);
    expect(onIt(m, b, now)).toBe(false);
    apply(m, { type: "focus", data: { thread: b } });
    expect(onIt(m, a, now)).toBe(false);
    apply(m, { type: "unfocus", data: { thread: b } });
    expect(onIt(m, a, now)).toBe(true);
    const at = new Date(now).toISOString();
    apply(m, { type: "look", data: { id: "L", app: "X", from: at, to: at } });
    expect(onIt(m, a, now)).toBe(false);
  });

  it("news from anything, not only Claude: it says what it's about, and an answer comes before it", () => {
    const m = new Model();
    const a = thread(m, "A");
    apply(m, { type: "wait", data: { from: "Example streams", thread: a, for: "news", about: "E-said" } });
    expect(waiting(m, later)).toMatchObject([{ thread: a, for: "news", about: "E-said" }]);
    apply(m, wait("s1", a, "answer"));
    expect(waiting(m, later)).toMatchObject([{ thread: a, for: "answer", about: "E-said" }]);
  });
});
