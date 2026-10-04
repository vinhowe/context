import { describe, it, expect } from "vitest";
import { upsert } from "./transcripts.js";
import type { RunRecord } from "@note-agent/shared";

const rec = (id: string, text: string, at = "2026-08-25T20:00:00Z"): RunRecord => ({
  id,
  threadId: null,
  initiator: "user",
  target: { kind: "today" },
  notePath: "x",
  status: "done",
  turns: [{ at, text }],
  events: [
    { at, kind: "user_message", text },
    { at, kind: "agent_message", text: "Done." },
  ],
  baselineSha: null,
  postSha: null,
  diff: null,
  billing: null,
  summary: null,
  error: null,
  pendingAction: null,
  createdAt: at,
  updatedAt: at,
});

describe("overlay transcripts", () => {
  it("newest session lands at the top", () => {
    const a = upsert("", rec("a", "first request"));
    const b = upsert(a, rec("b", "second request", "2026-08-25T21:00:00Z"));
    expect(b.indexOf("second request")).toBeLessThan(b.indexOf("first request"));
    expect(b.startsWith("# Overlay transcripts")).toBe(true);
  });
  it("a follow-up rewrites its own section in place, no duplicate", () => {
    const a = upsert("", rec("a", "first request"));
    const b = upsert(a, rec("b", "second request", "2026-08-25T21:00:00Z"));
    const a2 = rec("a", "first request");
    a2.events.push({ at: "2026-08-25T20:05:00Z", kind: "user_message", text: "and a follow-up" });
    const c = upsert(b, a2);
    expect(c.match(/<!-- run:a -->/g)?.length).toBe(1);
    expect(c).toContain("and a follow-up");
    expect(c.indexOf("second request")).toBeLessThan(c.indexOf("first request")); // order kept
  });
});
