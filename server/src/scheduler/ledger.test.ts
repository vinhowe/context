import { describe, it, expect } from "vitest";
import { RunLedger } from "./ledger.js";

const NOW = new Date("2026-07-11T12:00:00Z").getTime();
const HOUR = 60 * 60 * 1000;

describe("RunLedger", () => {
  const runs = [
    { notePath: "/vault/shave.md", createdAt: "2026-07-11T11:40:00Z", initiator: "scheduled" as const }, // 20m ago
    { notePath: "/vault/shave.md", createdAt: "2026-07-11T09:00:00Z", initiator: "scheduled" as const }, // 3h ago
    { notePath: "/vault/specs/review.md", createdAt: "2026-07-10T18:00:00Z", initiator: "scheduled" as const }, // yesterday
    { notePath: "/vault/2026-07-11.md", createdAt: "2026-07-11T11:50:00Z", initiator: "user" as const }, // a user capture
  ];
  const led = new RunLedger(runs, NOW, "/vault");

  it("normalizes absolute paths to vault-relative", () => {
    expect(led.lastFiredAt("shave.md")?.toISOString()).toBe("2026-07-11T11:40:00.000Z");
    expect(led.lastFiredAt("nope.md")).toBeNull();
  });
  it("counts runs in a window per note and globally (all initiators)", () => {
    expect(led.runsInWindow("shave.md", HOUR)).toBe(1); // only the 20m-ago one
    expect(led.runsInWindow("shave.md", 4 * HOUR)).toBe(2);
    expect(led.globalRunsInWindow(HOUR)).toBe(2); // shave 20m + user capture 10m
    expect(led.globalRunsInWindow(48 * HOUR)).toBe(4);
  });
  it("reports only scheduled fires for the dead-man scan", () => {
    const recent = led.recentlyFired(48 * HOUR);
    const byPath = Object.fromEntries(recent.map((r) => [r.path, r.lastFiredAt.toISOString()]));
    expect(byPath["shave.md"]).toBe("2026-07-11T11:40:00.000Z"); // most recent
    expect(byPath["specs/review.md"]).toBe("2026-07-10T18:00:00.000Z");
    expect(byPath["2026-07-11.md"]).toBeUndefined(); // user capture, not a spec
    expect(led.recentlyFired(HOUR).map((r) => r.path)).toEqual(["shave.md"]);
  });
});
