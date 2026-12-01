import { describe, expect, it } from "vitest";
import { resolveIssueId } from "./graph.ts";
import { projectIssues } from "./project.ts";
import { newIssueId } from "./store.ts";
import { ISSUE_ID_PREFIX, normalizeIssueId } from "./types.ts";
import { parseIssueOp } from "./validate.ts";

describe("ctx- issue ID prefix and legacy i- canonicalization", () => {
  it("generates ctx-<hex6> IDs and normalizes legacy i-<hex6> IDs without altering short/custom IDs", () => {
    expect(ISSUE_ID_PREFIX).toBe("ctx-");
    expect(newIssueId()).toMatch(/^ctx-[0-9a-f]{6}$/);
    expect(normalizeIssueId("i-47ce1f")).toBe("ctx-47ce1f");
    expect(normalizeIssueId("i-AB12CD")).toBe("ctx-ab12cd");
    expect(normalizeIssueId("ctx-47ce1f")).toBe("ctx-47ce1f");
    expect(normalizeIssueId("i-1")).toBe("i-1");
  });

  it("canonicalizes legacy i-<hex6> fields during parseIssueOp and resolves ctx-, bare, and legacy queries", () => {
    const create = parseIssueOp({
      opId: "o-leg",
      at: "2026-11-30T10:00:00Z",
      actor: "vin",
      device: "photon",
      issueId: "i-47ce1f",
      type: "create",
      title: "Legacy op",
      blockedBy: ["i-f69264"],
      parent: "i-add3f4",
    });
    expect(create?.type).toBe("create");
    if (create?.type === "create") {
      expect(create.issueId).toBe("ctx-47ce1f");
      expect(create.blockedBy).toEqual(["ctx-f69264"]);
      expect(create.parent).toBe("ctx-add3f4");
    }

    const link = parseIssueOp({
      opId: "o-link",
      at: "2026-11-30T10:01:00Z",
      actor: "vin",
      device: "photon",
      issueId: "i-47ce1f",
      type: "link",
      kind: "blockedBy",
      targetId: "i-f69264",
    });
    expect(link?.type === "link" ? link.targetId : null).toBe("ctx-f69264");

    const map = projectIssues(create ? [create] : []);
    expect(resolveIssueId(map, "ctx-47ce1f")).toMatchObject({ id: "ctx-47ce1f" });
    expect(resolveIssueId(map, "47ce")).toMatchObject({ id: "ctx-47ce1f" });
    expect(resolveIssueId(map, "i-47ce1f")).toMatchObject({ id: "ctx-47ce1f" });
  });
});
