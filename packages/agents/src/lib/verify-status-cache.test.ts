import { projectIssues, verifyQueue, type Issue, type IssueOp } from "@context/issues/core";
import { describe, expect, it } from "vitest";

import { groupVerifyIssues, hasNonLiveVerify } from "./verify-groups";
import type { VerifyBuildStatus } from "./verify-status";
import {
  createVerifyStatusCache,
  deploymentsSignature,
  recordVerifyStatuses,
  resolveVerifyStatuses,
  withVerifyBuildInfo,
  withVerifyDeploymentsEvent,
} from "./verify-status-cache";

function makeIssue(id: string, overrides: Partial<Issue> = {}): Issue {
  return {
    id,
    title: `Issue ${id}`,
    status: "verify",
    app: "agents",
    verifiedCommit: "aaaaaaa",
    tags: [],
    createdAt: "2026-11-28T00:00:00Z",
    updatedAt: "2026-11-28T00:00:00Z",
    createdBy: "vin",
    device: "photon",
    blockedBy: [],
    attachments: [],
    notes: [],
    ...overrides,
  };
}

const LIVE: VerifyBuildStatus = { state: "live", targetApp: "sidebar", fixSha: "aaaaaaa", runningSha: "bbbbbbb" };
const STAGED: VerifyBuildStatus = {
  state: "staged",
  targetApp: "sidebar",
  fixSha: "aaaaaaa",
  runningSha: "1111111",
  stagedSha: "bbbbbbb",
};

const DEPLOYMENTS_V1 = [
  { app: "sidebar", device: "photon", runningSha: "bbbbbbb", stagedSha: null, updatedAt: "2026-11-28T00:00:00Z" },
];
const DEPLOYMENTS_V1_LATER = [
  { app: "sidebar", device: "photon", runningSha: "bbbbbbb", stagedSha: null, updatedAt: "2026-11-28T01:00:00Z" },
];
const DEPLOYMENTS_V2 = [
  { app: "sidebar", device: "photon", runningSha: "ccccccc", stagedSha: null, updatedAt: "2026-11-28T02:00:00Z" },
];

describe("verify-status-cache", () => {
  it("preserves last-known live status across close + refresh + undo so Live header never flashes", () => {
    const i1 = makeIssue("i-1");
    const i2 = makeIssue("i-2");
    const depSig = deploymentsSignature(DEPLOYMENTS_V1);

    // Initial verify queue: both issues live -> flat list, no "Live in this build" header.
    let cache = createVerifyStatusCache({ runningSha: "bbbbbbb", stagedSha: null });
    cache = recordVerifyStatuses(
      cache,
      new Map([
        ["i-1", i1],
        ["i-2", i2],
      ]),
      {
        statuses: { "i-1": LIVE, "i-2": LIVE },
        deploymentSignature: depSig,
      },
    );

    const initialStatuses = resolveVerifyStatuses([i1, i2], cache);
    expect(hasNonLiveVerify(groupVerifyIssues([i1, i2], initialStatuses))).toBe(false);

    // User closes i-1, and server /issues/verify-status refreshes with only i-2.
    const i1Closed: Issue = { ...i1, status: "closed" };
    cache = recordVerifyStatuses(
      cache,
      new Map([
        ["i-1", i1Closed],
        ["i-2", i2],
      ]),
      {
        statuses: { "i-2": LIVE },
        deploymentSignature: deploymentsSignature(DEPLOYMENTS_V1_LATER),
      },
    );

    // User presses u / Cmd+Z: i-1 optimistically returns to verify BEFORE /issues/verify-status finishes.
    const i1Restored: Issue = { ...i1, status: "verify" };
    const frame0Statuses = resolveVerifyStatuses([i1Restored, i2], cache);
    expect(frame0Statuses["i-1"]).toEqual(LIVE);
    expect(frame0Statuses["i-2"]).toEqual(LIVE);

    const frame0Groups = groupVerifyIssues([i1Restored, i2], frame0Statuses);
    expect(frame0Groups.live.map((i) => i.id)).toEqual(["i-1", "i-2"]);
    expect(frame0Groups.unchecked).toHaveLength(0);
    expect(frame0Groups.notDeployed).toHaveLength(0);
    expect(hasNonLiveVerify(frame0Groups)).toBe(false);

    // Async refresh reconciles cleanly with identical result.
    cache = recordVerifyStatuses(
      cache,
      new Map([
        ["i-1", i1Restored],
        ["i-2", i2],
      ]),
      {
        statuses: { "i-1": LIVE, "i-2": LIVE },
        deploymentSignature: depSig,
      },
    );
    const settledGroups = groupVerifyIssues([i1Restored, i2], resolveVerifyStatuses([i1Restored, i2], cache));
    expect(hasNonLiveVerify(settledGroups)).toBe(false);
  });

  it("invalidates cached status when verifiedCommit or app changes on an issue", () => {
    const i1 = makeIssue("i-1", { verifiedCommit: "aaaaaaa", app: "agents" });
    let cache = createVerifyStatusCache();
    cache = recordVerifyStatuses(cache, new Map([["i-1", i1]]), {
      statuses: { "i-1": LIVE },
      deploymentSignature: deploymentsSignature(DEPLOYMENTS_V1),
    });

    const newCommit = makeIssue("i-1", { verifiedCommit: "ddddddd", app: "agents" });
    expect(resolveVerifyStatuses([newCommit], cache)).toEqual({});

    const newApp = makeIssue("i-1", { verifiedCommit: "aaaaaaa", app: "canvas" });
    expect(resolveVerifyStatuses([newApp], cache)).toEqual({});
  });

  it("invalidates closed-issue cache on deployment change without flashing active verify rows", () => {
    const i1 = makeIssue("i-1");
    const i2 = makeIssue("i-2");
    let cache = createVerifyStatusCache();
    cache = recordVerifyStatuses(
      cache,
      new Map([
        ["i-1", i1],
        ["i-2", i2],
      ]),
      {
        statuses: { "i-1": STAGED, "i-2": LIVE },
        deploymentSignature: deploymentsSignature(DEPLOYMENTS_V1),
      },
    );

    // i-1 is closed and refreshed out of live statuses.
    cache = recordVerifyStatuses(
      cache,
      new Map([
        ["i-1", { ...i1, status: "closed" }],
        ["i-2", i2],
      ]),
      {
        statuses: { "i-2": LIVE },
        deploymentSignature: deploymentsSignature(DEPLOYMENTS_V1),
      },
    );

    // SSE deployments event arrives with a new build SHA.
    cache = withVerifyDeploymentsEvent(cache, JSON.stringify({ deployments: DEPLOYMENTS_V2 }));

    // Active row i-2 stays smooth until fetch completes, while re-opened i-1 does not reuse stale STAGED status.
    const resolved = resolveVerifyStatuses([i1, i2], cache);
    expect(resolved["i-2"]).toEqual(LIVE);
    expect(resolved["i-1"]).toBeUndefined();
  });

  it("invalidates closed-issue cache when viewer buildInfo changes", () => {
    const i1 = makeIssue("i-1");
    const i2 = makeIssue("i-2");
    let cache = createVerifyStatusCache({ runningSha: "1111111", stagedSha: "bbbbbbb" });
    cache = recordVerifyStatuses(
      cache,
      new Map([
        ["i-1", i1],
        ["i-2", i2],
      ]),
      {
        statuses: { "i-1": STAGED, "i-2": STAGED },
        deploymentSignature: deploymentsSignature(DEPLOYMENTS_V1),
      },
    );
    cache = recordVerifyStatuses(
      cache,
      new Map([
        ["i-1", { ...i1, status: "closed" }],
        ["i-2", i2],
      ]),
      {
        statuses: { "i-2": STAGED },
        deploymentSignature: deploymentsSignature(DEPLOYMENTS_V1),
      },
    );

    // Viewer restarts onto new running build.
    cache = withVerifyBuildInfo(cache, { runningSha: "bbbbbbb", stagedSha: null });
    const resolved = resolveVerifyStatuses([i1, i2], cache);
    expect(resolved["i-1"]).toBeUndefined();
    expect(resolved["i-2"]).toEqual(STAGED);
  });

  it("matches real projectIssues op projection when commitless undo clears verifiedCommit", () => {
    const ops: IssueOp[] = [
      {
        opId: "op-1",
        at: "2026-11-28T00:00:00Z",
        actor: "vin",
        device: "photon",
        issueId: "i-1",
        type: "create",
        title: "One",
        app: "agents",
        status: "open",
      },
      {
        opId: "op-1v",
        at: "2026-11-28T00:01:00Z",
        actor: "agent",
        device: "photon",
        issueId: "i-1",
        type: "update",
        status: "verify",
        commit: "aaaaaaa",
      },
      {
        opId: "op-2",
        at: "2026-11-28T00:00:00Z",
        actor: "vin",
        device: "photon",
        issueId: "i-2",
        type: "create",
        title: "Two",
        app: "agents",
        status: "open",
      },
      {
        opId: "op-2v",
        at: "2026-11-28T00:02:00Z",
        actor: "agent",
        device: "photon",
        issueId: "i-2",
        type: "update",
        status: "verify",
        commit: "bbbbbbb",
      },
    ];
    const depSig = deploymentsSignature(DEPLOYMENTS_V1);
    let byId = projectIssues(ops);
    let cache = createVerifyStatusCache();
    cache = recordVerifyStatuses(cache, byId, {
      statuses: { "i-1": LIVE, "i-2": LIVE },
      deploymentSignature: depSig,
    });

    // Close i-1 and refresh statuses without i-1.
    ops.push({
      opId: "op-close",
      at: "2026-11-28T00:03:00Z",
      actor: "vin",
      device: "agents-ui",
      issueId: "i-1",
      type: "update",
      status: "closed",
    });
    byId = projectIssues(ops);
    cache = recordVerifyStatuses(cache, byId, { statuses: { "i-2": LIVE }, deploymentSignature: depSig });

    // Undo closing i-1 emits a commitless status="verify" op (which deletes verifiedCommit and adds a round).
    ops.push({
      opId: "op-undo",
      at: "2026-11-28T00:04:00Z",
      actor: "vin",
      device: "agents-ui",
      issueId: "i-1",
      type: "update",
      status: "verify",
    });
    byId = projectIssues(ops);
    expect(byId.get("i-1")?.verifiedCommit).toBeUndefined();

    const queue = verifyQueue(byId);
    const frame0 = resolveVerifyStatuses(queue, cache);
    expect(frame0["i-1"]).toEqual(LIVE);
    expect(hasNonLiveVerify(groupVerifyIssues(queue, frame0))).toBe(false);
  });
});
