import { describe, expect, it } from "vitest";
import type { Draft } from "./events";
import { Model } from "./model";
import { counted, ranOf } from "./counted";

/** At 2026-10-08 `h`:`m` local time (ISO). */
const T = (h: number, m = 0): string => new Date(2026, 9, 8, h, m).toISOString();
const DAY = "2026-10-08";

let n = 0;
/** Each fact said at its moment. */
function say(m: Model, ...said: [string, Draft][]): void {
  for (const [at, d] of said)
    m.apply({ id: `E${String(n++).padStart(4, "0")}`, v: 1, at, actor: "you", device: "t", ...d });
}

/** Blog and Mail as threads, and Blog started at 10:00. */
function blogStarted(): Model {
  const m = new Model();
  say(
    m,
    [T(8), { type: "create", data: { entry: "Blog", text: "Blog" } }],
    [T(8), { type: "create", data: { entry: "Mail", text: "Mail" } }],
    [T(10), { type: "task", data: { color: 0, from: null, name: "Blog" } }],
  );
  return m;
}

const focus = (thread: string): Draft => ({ type: "focus", data: { thread } });
const yieldFrom = (thread: string): Draft => ({ type: "unfocus", data: { thread, reason: "yield" } });

describe("seen beats vouched for (the-model.md)", () => {
  it("a visit to Mail is Mail's time; out of the sidebar, Blog's again, with nothing to restart", () => {
    const m = blogStarted();
    say(m, [T(9), focus("Mail")], [T(9, 5), yieldFrom("Mail")]); // (the sidebar gave up the keyboard once: visits count)
    say(m, [T(10, 30), focus("Mail")], [T(10, 45), yieldFrom("Mail")]);
    expect(ranOf(m, DAY, "Mail")).toEqual([{ from: 630, to: 645 }]);
    expect(ranOf(m, DAY, "Blog")).toEqual([{ from: 600, to: 630 }, { from: 645 }]);
  });

  it("before the sidebar first gave up the keyboard, a visit isn't counted: the tasks say where you were", () => {
    const m = blogStarted();
    say(m, [T(10, 30), focus("Mail")], [T(10, 45), { type: "unfocus", data: { thread: "Mail" } }]);
    expect(ranOf(m, DAY, "Mail")).toEqual([]);
    expect(ranOf(m, DAY, "Blog")).toEqual([{ from: 600 }]);
  });

  it("a visit has the clock alone; what's started shares it again after", () => {
    const m = blogStarted();
    say(
      m,
      [T(9), focus("Mail")],
      [T(9, 5), yieldFrom("Mail")],
      [T(11), { type: "task", data: { color: 1, from: null, alongside: true } }], // (a pedal's, not named yet)
      [T(11, 30), focus("Mail")],
      [T(12), { type: "unfocus", data: { thread: "Mail", reason: "idle", since: T(11, 50) } }],
    );
    expect(ranOf(m, DAY, "Blog")).toEqual([
      { from: 600, to: 660 },
      { from: 660, to: 690, share: 2 },
      { from: 710, share: 2 },
    ]);
    expect(counted(m, DAY).find((p) => p.from === 690)).toEqual({ from: 690, to: 710, threads: ["Mail"], n: 1 });
  });

  it("a look at an app has the clock alone, and never a thread; a visit wins over one", () => {
    const m = blogStarted();
    const look = (id: string, from: string, to: string): Draft => ({ type: "look", data: { id, app: "X", from, to } });
    say(m, [T(9), focus("Mail")], [T(9, 5), yieldFrom("Mail")]);
    say(m, [T(10, 20), look("L1", T(10, 20), T(10, 20))], [T(10, 23), look("L1", T(10, 20), T(10, 23))]);
    expect(ranOf(m, DAY, "Blog")).toEqual([{ from: 600, to: 620 }, { from: 623 }]);
    expect(counted(m, DAY).find((p) => p.from === 620)).toEqual({ from: 620, to: 623, threads: [], n: 1, app: "X" });
    say(m, [T(10, 40), focus("Mail")], [T(10, 50), yieldFrom("Mail")], [T(10, 50), look("L2", T(10, 45), T(10, 50))]);
    expect(ranOf(m, DAY, "Mail")).toEqual([{ from: 640, to: 650 }]);
  });

  it("a day over leaves what's still going at the end of its evening (W8)", () => {
    const m = blogStarted();
    expect(ranOf(m, DAY, "Blog", true)).toEqual([{ from: 600, to: 22 * 60 }]);
  });
});
