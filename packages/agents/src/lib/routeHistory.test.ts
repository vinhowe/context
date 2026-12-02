import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import type { Route } from "./route.svelte";
import {
  canStepBack,
  canStepForward,
  createRouteHistory,
  pushRoute,
  replaceCurrentRoute,
  routeHistoryKey,
  stepRouteHistory,
} from "./routeHistory";

const ENV_A = "env-a" as EnvironmentId;
const THREAD_1 = "thr-1" as ThreadId;
const THREAD_2 = "thr-2" as ThreadId;

describe("routeHistory", () => {
  it("tracks back and forward navigation across views and threads", () => {
    let history = createRouteHistory({ view: "issues", tab: "ready" });
    expect(canStepBack(history)).toBe(false);
    expect(canStepForward(history)).toBe(false);

    history = pushRoute(history, { view: "thread", environmentId: ENV_A, threadId: THREAD_1 });
    history = pushRoute(history, { view: "outliner" });
    expect(canStepBack(history)).toBe(true);
    expect(canStepForward(history)).toBe(false);

    const back1 = stepRouteHistory(history, -1);
    expect(back1.route).toEqual({ view: "thread", environmentId: ENV_A, threadId: THREAD_1 });
    expect(canStepBack(back1.state)).toBe(true);
    expect(canStepForward(back1.state)).toBe(true);

    const back2 = stepRouteHistory(back1.state, -1);
    expect(back2.route).toEqual({ view: "issues", tab: "ready" });
    expect(canStepBack(back2.state)).toBe(false);
    expect(canStepForward(back2.state)).toBe(true);

    const fwd = stepRouteHistory(back2.state, 1);
    expect(fwd.route).toEqual({ view: "thread", environmentId: ENV_A, threadId: THREAD_1 });
  });

  it("drops forward branch when pushing after stepping back", () => {
    let history = createRouteHistory({ view: "issues", tab: "ready" });
    history = pushRoute(history, { view: "new" });
    history = pushRoute(history, { view: "canvas" });

    const stepped = stepRouteHistory(history, -1);
    const branched = pushRoute(stepped.state, { view: "thread", environmentId: ENV_A, threadId: THREAD_2 });

    expect(canStepForward(branched)).toBe(false);
    expect(canStepBack(branched)).toBe(true);
    expect(stepRouteHistory(branched, -1).route).toEqual({ view: "new" });
  });

  it("coalesces consecutive updates in the same issues tab without duplicating history", () => {
    let history = createRouteHistory({ view: "issues", tab: "ready" });
    history = pushRoute(history, { view: "issues", tab: "ready", issueId: "ctx-1" });
    history = replaceCurrentRoute(history, { view: "issues", tab: "ready", issueId: "ctx-2" });

    expect(history.entries).toHaveLength(1);
    expect(history.entries[0]).toEqual({ view: "issues", tab: "ready", issueId: "ctx-2" });
    expect(canStepBack(history)).toBe(false);

    history = pushRoute(history, { view: "issues", tab: "verify" });
    expect(history.entries).toHaveLength(2);
    expect(canStepBack(history)).toBe(true);
  });

  it("bounds history size and ignores out-of-range steps", () => {
    let history = createRouteHistory({ view: "new" });
    for (let i = 0; i < 80; i++) {
      const next: Route = { view: "thread", environmentId: ENV_A, threadId: `thr-${String(i)}` as ThreadId };
      history = pushRoute(history, next);
    }
    expect(history.entries.length).toBeLessThanOrEqual(50);
    expect(stepRouteHistory(history, 1).route).toBeNull();
    expect(routeHistoryKey({ view: "canvas" })).toBe("canvas");
  });
});
