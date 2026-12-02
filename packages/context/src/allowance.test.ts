import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Allowance } from "./allowance";
import { Stopwatch } from "./stopwatch";

/** chrome.storage.local, as far as the allowance uses it: kept in a map, read back at once. */
function stubStorage(): void {
  const kept: Record<string, unknown> = {};
  vi.stubGlobal("chrome", {
    storage: {
      onChanged: { addListener: () => undefined, removeListener: () => undefined },
      local: {
        get: (key: string) => Promise.resolve({ [key]: kept[key] }),
        set: (items: Record<string, unknown>) => Promise.resolve(Object.assign(kept, items)),
      },
    },
  });
}

const START_MS = Date.parse("2026-10-05T14:00:00Z");

describe("five minutes a wait buys", () => {
  let front = true;
  let now = START_MS;
  const site = { ready: true, gated: true };
  beforeEach(() => {
    site.gated = true;
    now = START_MS;
    vi.useFakeTimers({ now: START_MS });
    stubStorage();
    front = true;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const allowance = async (): Promise<Allowance> => {
    const a = new Allowance(
      site,
      new AbortController().signal,
      new Stopwatch(
        () => front,
        () => now,
      ),
    );
    await vi.waitFor(() => {
      expect(a.ready).toBe(true);
    });
    return a;
  };

  /** `ms` on, a quarter second at a time. */
  const pass = (a: Allowance, ms: number): void => {
    for (let t = 0; t < ms; t += 250) {
      now += 250;
      vi.advanceTimersByTime(250);
      a.tick();
    }
  };

  it("has none to begin with, and five minutes once granted, spent while in front", async () => {
    const a = await allowance();
    expect(a.free()).toBe(false);
    await a.grant();
    a.tick();
    pass(a, 4 * 60_000);
    expect(a.free()).toBe(true);
    front = false;
    pass(a, 2 * 60_000);
    front = true;
    expect(a.free()).toBe(true);
    pass(a, 60_000);
    expect(a.free()).toBe(false);
  });

  it("lapses after five minutes away from every one of the sites", async () => {
    const a = await allowance();
    await a.grant();
    a.tick();
    front = false;
    pass(a, 4 * 60_000);
    expect(a.free()).toBe(true);
    pass(a, 60_000 + 250);
    expect(a.free()).toBe(false);
  });

  it("lets an ungated site through, without spending any", async () => {
    const a = await allowance();
    site.gated = false;
    expect(a.free()).toBe(true);
    site.gated = true;
    await a.grant();
    a.tick();
    pass(a, 3 * 60_000);
    site.gated = false;
    pass(a, 3 * 60_000);
    site.gated = true;
    pass(a, 90_000);
    expect(a.free()).toBe(true);
    pass(a, 30_000);
    expect(a.free()).toBe(false);
  });

  it("is kept for the other tabs", async () => {
    const a = await allowance();
    await a.grant();
    const b = await allowance();
    expect(b.free()).toBe(true);
  });
});
