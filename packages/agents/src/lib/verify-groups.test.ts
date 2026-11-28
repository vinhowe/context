import type { Issue } from "@context/issues/core";
import { describe, expect, it } from "vitest";
import {
  groupVerifyIssues,
  hasNonLiveVerify,
  hasRestartableStaged,
  verifyBucketFor,
  verifyTabTooltip,
  visibleVerifyIssues,
} from "./verify-groups";
import type { VerifyBuildStatus } from "./verify-status";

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
  it("groups live and unknown into live, staged into staged, and not_deployed into notDeployed", () => {
    const issues = [makeIssue("i-live"), makeIssue("i-staged"), makeIssue("i-unmerged"), makeIssue("i-legacy")];
    const statuses: Record<string, VerifyBuildStatus> = {
      "i-live": { state: "live", targetApp: "sidebar", fixSha: "aaaaaaa" },
      "i-staged": { state: "staged", targetApp: "sidebar", fixSha: "bbbbbbb" },
      "i-unmerged": { state: "not_deployed", targetApp: "canvas-ipad", fixSha: "ccccccc" },
      "i-legacy": { state: "unknown", targetApp: "sidebar" },
    };
    const groups = groupVerifyIssues(issues, statuses);
    expect(groups.live.map((i) => i.id)).toEqual(["i-live", "i-legacy"]);
    expect(groups.staged.map((i) => i.id)).toEqual(["i-staged"]);
    expect(groups.notDeployed.map((i) => i.id)).toEqual(["i-unmerged"]);
    expect(hasNonLiveVerify(groups)).toBe(true);
    expect(verifyTabTooltip(groups)).toBe("2 live, 1 restart to test, 1 not deployed");
  });

  it("reports only live items as visible when secondary buckets are collapsed", () => {
    const groups = groupVerifyIssues([makeIssue("i-1"), makeIssue("i-2"), makeIssue("i-3")], {
      "i-1": { state: "live", targetApp: "sidebar" },
      "i-2": { state: "staged", targetApp: "sidebar" },
      "i-3": { state: "not_deployed", targetApp: "sidebar" },
    });
    expect(visibleVerifyIssues(groups, { staged: false, notDeployed: false }).map((i) => i.id)).toEqual(["i-1"]);
    expect(visibleVerifyIssues(groups, { staged: true, notDeployed: false }).map((i) => i.id)).toEqual(["i-1", "i-2"]);
    expect(visibleVerifyIssues(groups, { staged: true, notDeployed: true }).map((i) => i.id)).toEqual([
      "i-1",
      "i-2",
      "i-3",
    ]);
  });

  it("detects sidebar restartability and leaves all-live queues ungrouped", () => {
    const allLive = groupVerifyIssues([makeIssue("i-1")], {
      "i-1": { state: "live", targetApp: "sidebar" },
    });
    expect(hasNonLiveVerify(allLive)).toBe(false);
    expect(verifyTabTooltip(allLive)).toBeUndefined();
    expect(verifyBucketFor(undefined)).toBe("live");
    expect(hasRestartableStaged([makeIssue("i-s")], { "i-s": { state: "staged", targetApp: "sidebar" } })).toBe(true);
    expect(hasRestartableStaged([makeIssue("i-s")], { "i-s": { state: "staged", targetApp: "canvas-web" } })).toBe(
      false,
    );
  });
});
