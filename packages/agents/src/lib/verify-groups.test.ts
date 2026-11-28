import type { Issue, IssueOp } from "@context/issues/core";
import { describe, expect, it } from "vitest";
import {
  groupVerifyIssues,
  hasNonLiveVerify,
  hasRestartableStaged,
  VERIFY_NOT_DEPLOYED_HEADER_ID,
  VERIFY_STAGED_HEADER_ID,
  verifyBucketFor,
  verifyBucketForNavId,
  verifyStateForFilter,
  verifyTabTooltip,
  visibleVerifyIssues,
  visibleVerifyNavIds,
} from "./verify-groups";
import { pruneStaleVerifyStatuses, type VerifyBuildStatus } from "./verify-status";

function makeIssue(id: string): Issue {
  return {
    id,
    title: `Issue ${id}`,
    status: "verify",
    tags: [],
    createdAt: "2026-11-28T00:00:00Z",
    updatedAt: "2026-11-28T00:00:00Z",
    createdBy: "vin",
    device: "photon",
    blockedBy: [],
    attachments: [],
    notes: [],
  };
}

describe("verify-groups", () => {
  it("keeps unknown legacy items in unchecked rather than live", () => {
    const issues = [makeIssue("i-live"), makeIssue("i-staged"), makeIssue("i-unmerged"), makeIssue("i-legacy")];
    const statuses: Record<string, VerifyBuildStatus> = {
      "i-live": { state: "live", targetApp: "sidebar", fixSha: "aaaaaaa" },
      "i-staged": { state: "staged", targetApp: "sidebar", fixSha: "bbbbbbb" },
      "i-unmerged": { state: "not_deployed", targetApp: "canvas-ipad", fixSha: "ccccccc" },
      "i-legacy": { state: "unknown", targetApp: "sidebar" },
    };
    const groups = groupVerifyIssues(issues, statuses);
    expect(groups.live.map((i) => i.id)).toEqual(["i-live"]);
    expect(groups.unchecked.map((i) => i.id)).toEqual(["i-legacy"]);
    expect(groups.staged.map((i) => i.id)).toEqual(["i-staged"]);
    expect(groups.notDeployed.map((i) => i.id)).toEqual(["i-unmerged"]);
    expect(hasNonLiveVerify(groups)).toBe(true);
    expect(verifyTabTooltip(groups)).toBe("1 live, 1 unchecked, 1 restart to test, 1 not deployed");
  });

  it("scopes multi-platform issues to the active app filter", () => {
    const issue = makeIssue("i-cross");
    const status: VerifyBuildStatus = {
      state: "not_deployed",
      targetApp: "canvas-ipad",
      fixSha: "aaaaaaa",
      targets: [
        { app: "canvas-web", state: "live", runningSha: "bbbbbbb" },
        { app: "canvas-ipad", state: "not_deployed" },
      ],
    };
    expect(verifyStateForFilter(status, null)).toBe("not_deployed");
    expect(verifyStateForFilter(status, "canvas")).toBe("live");
    expect(verifyStateForFilter(status, "canvas-ipad")).toBe("not_deployed");
    expect(verifyStateForFilter(status, "sidebar")).toBe("not_deployed");

    const allGroups = groupVerifyIssues([issue], { "i-cross": status }, null);
    expect(allGroups.live).toHaveLength(0);
    expect(allGroups.notDeployed.map((i) => i.id)).toEqual(["i-cross"]);

    const webGroups = groupVerifyIssues([issue], { "i-cross": status }, "canvas");
    expect(webGroups.live.map((i) => i.id)).toEqual(["i-cross"]);
    expect(webGroups.notDeployed).toHaveLength(0);
  });

  it("keeps live and unchecked visible when secondary buckets are collapsed", () => {
    const groups = groupVerifyIssues([makeIssue("i-1"), makeIssue("i-legacy"), makeIssue("i-2"), makeIssue("i-3")], {
      "i-1": { state: "live", targetApp: "sidebar" },
      "i-legacy": { state: "unknown", targetApp: "sidebar" },
      "i-2": { state: "staged", targetApp: "sidebar" },
      "i-3": { state: "not_deployed", targetApp: "sidebar" },
    });
    expect(visibleVerifyIssues(groups, { staged: false, notDeployed: false }).map((i) => i.id)).toEqual([
      "i-1",
      "i-legacy",
    ]);
    expect(visibleVerifyIssues(groups, { staged: true, notDeployed: false }).map((i) => i.id)).toEqual([
      "i-1",
      "i-legacy",
      "i-2",
    ]);
    expect(visibleVerifyIssues(groups, { staged: true, notDeployed: true }).map((i) => i.id)).toEqual([
      "i-1",
      "i-legacy",
      "i-2",
      "i-3",
    ]);

    expect(verifyBucketForNavId(VERIFY_STAGED_HEADER_ID)).toBe("staged");
    expect(verifyBucketForNavId(VERIFY_NOT_DEPLOYED_HEADER_ID)).toBe("notDeployed");
    expect(verifyBucketForNavId("i-1")).toBeNull();
    expect(verifyBucketForNavId(null)).toBeNull();

    expect(visibleVerifyNavIds(groups, { staged: false, notDeployed: false })).toEqual([
      "i-1",
      "i-legacy",
      VERIFY_STAGED_HEADER_ID,
      VERIFY_NOT_DEPLOYED_HEADER_ID,
    ]);
    expect(visibleVerifyNavIds(groups, { staged: false, notDeployed: true })).toEqual([
      "i-1",
      "i-legacy",
      VERIFY_STAGED_HEADER_ID,
      VERIFY_NOT_DEPLOYED_HEADER_ID,
      "i-3",
    ]);
    expect(visibleVerifyNavIds(groups, { staged: true, notDeployed: true })).toEqual([
      "i-1",
      "i-legacy",
      VERIFY_STAGED_HEADER_ID,
      "i-2",
      VERIFY_NOT_DEPLOYED_HEADER_ID,
      "i-3",
    ]);
  });

  it("detects sidebar restartability across targets and leaves all-live or all-unchecked flat", () => {
    const allLive = groupVerifyIssues([makeIssue("i-1")], {
      "i-1": { state: "live", targetApp: "sidebar" },
    });
    expect(hasNonLiveVerify(allLive)).toBe(false);
    expect(verifyTabTooltip(allLive)).toBeUndefined();

    const onlyPending = groupVerifyIssues([makeIssue("i-u")], {});
    expect(verifyBucketFor(undefined)).toBe("pending");
    expect(verifyBucketFor({ state: "unknown", targetApp: "sidebar" })).toBe("unchecked");
    expect(hasNonLiveVerify(onlyPending)).toBe(false);

    const mixedLiveUnchecked = groupVerifyIssues([makeIssue("i-1"), makeIssue("i-u")], {
      "i-1": { state: "live", targetApp: "sidebar" },
      "i-u": { state: "unknown", targetApp: "sidebar" },
    });
    expect(hasNonLiveVerify(mixedLiveUnchecked)).toBe(true);

    const multiStaged: VerifyBuildStatus = {
      state: "staged",
      targetApp: "sidebar",
      targets: [
        { app: "sidebar", state: "staged" },
        { app: "canvas-web", state: "live" },
      ],
    };
    expect(hasRestartableStaged([makeIssue("i-s")], { "i-s": multiStaged })).toBe(true);
    expect(hasRestartableStaged([makeIssue("i-s")], { "i-s": multiStaged }, "canvas")).toBe(false);
    expect(hasRestartableStaged([makeIssue("i-s")], { "i-s": { state: "staged", targetApp: "canvas-web" } })).toBe(
      false,
    );
  });

  it("keeps in-flight verify issues flat alongside live issues until status resolves", () => {
    const issues = [makeIssue("i-new"), makeIssue("i-live")];
    const inFlight = groupVerifyIssues(issues, {
      "i-live": { state: "live", targetApp: "sidebar", fixSha: "aaaaaaa" },
    });
    expect(inFlight.live.map((i) => i.id)).toEqual(["i-live"]);
    expect(inFlight.pending.map((i) => i.id)).toEqual(["i-new"]);
    expect(inFlight.unchecked).toHaveLength(0);
    expect(inFlight.notDeployed).toHaveLength(0);
    expect(hasNonLiveVerify(inFlight)).toBe(false);
    expect(verifyTabTooltip(inFlight)).toBeUndefined();
    expect(visibleVerifyIssues(inFlight, { staged: false, notDeployed: false }).map((i) => i.id)).toEqual([
      "i-new",
      "i-live",
    ]);
    expect(visibleVerifyNavIds(inFlight, { staged: false, notDeployed: false })).toEqual(["i-new", "i-live"]);

    // Once the server confirms i-new is live, the list remains flat with zero header transitions.
    const settledLive = groupVerifyIssues(issues, {
      "i-live": { state: "live", targetApp: "sidebar", fixSha: "aaaaaaa" },
      "i-new": { state: "live", targetApp: "sidebar", fixSha: "bbbbbbb" },
    });
    expect(hasNonLiveVerify(settledLive)).toBe(false);
    expect(settledLive.pending).toHaveLength(0);

    // If an in-flight issue arrives while already grouped, it stays out of unchecked.
    const alreadyGrouped = groupVerifyIssues([makeIssue("i-live"), makeIssue("i-new"), makeIssue("i-nd")], {
      "i-live": { state: "live", targetApp: "sidebar", fixSha: "aaaaaaa" },
      "i-nd": { state: "not_deployed", targetApp: "sidebar", fixSha: "ccccccc" },
    });
    expect(hasNonLiveVerify(alreadyGrouped)).toBe(true);
    expect(alreadyGrouped.pending.map((i) => i.id)).toEqual(["i-new"]);
    expect(alreadyGrouped.unchecked).toHaveLength(0);
    expect(visibleVerifyNavIds(alreadyGrouped, { staged: false, notDeployed: false })).toEqual([
      "i-live",
      "i-new",
      VERIFY_NOT_DEPLOYED_HEADER_ID,
    ]);
  });

  it("prunes cached verify statuses only when an issue's app or verified commit changes", () => {
    const live: VerifyBuildStatus = { state: "live", targetApp: "sidebar", fixSha: "aaaaaaa" };
    const statuses: Record<string, VerifyBuildStatus> = { "i-1": live };
    const base = { opId: "o", at: "2026-11-28T00:00:00Z", actor: "vin", device: "agents-ui", issueId: "i-1" };

    // Close and undo with same commit keep the cached status intact.
    const sameCommitOps: IssueOp[] = [
      { ...base, opId: "o1", type: "update", status: "closed" },
      { ...base, opId: "o2", type: "update", status: "verify", commit: "aaaaaaa" },
    ];
    expect(pruneStaleVerifyStatuses(statuses, sameCommitOps)).toBeNull();

    // New verified commit or app edit invalidates the stale entry.
    expect(
      pruneStaleVerifyStatuses(statuses, [
        { ...base, opId: "o3", type: "update", status: "verify", commit: "bbbbbbb" },
      ]),
    ).toEqual({});
    expect(pruneStaleVerifyStatuses(statuses, [{ ...base, opId: "o4", type: "update", app: "canvas" }])).toEqual({});
  });
});
