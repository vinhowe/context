import { describe, it, expect } from "vitest";
import { firstLine, effectsOf, recapOf, renderExchange, renderRecent, selectRecent } from "./recent.js";
import type { RunRecord } from "@note-agent/shared";

const TZ = "UTC";
const rec = (id: string, text: string, at = "2026-08-25T20:00:00Z", extra: Partial<RunRecord> = {}): RunRecord => ({
  id,
  threadId: null,
  initiator: "user",
  target: { kind: "today" },
  notePath: "x",
  status: "done",
  turns: [{ at, text }],
  events: [
    { at, kind: "user_message", text },
    { at, kind: "agent_message", text: "Done — added it.\nMore detail here." },
  ],
  baselineSha: null,
  postSha: null,
  diff: null,
  billing: null,
  summary: null,
  error: null,
  pendingAction: null,
  recap: null,
  createdAt: at,
  updatedAt: at,
  ...extra,
});

describe("firstLine", () => {
  it("skips blank lines, strips bullets, truncates", () => {
    expect(firstLine("\n\n- hello world\nsecond")).toBe("hello world");
    expect(firstLine("1. numbered")).toBe("numbered");
    expect(firstLine("x".repeat(120), 20)).toHaveLength(20);
    expect(firstLine(null)).toBe("");
  });
});

describe("effectsOf", () => {
  it("derives edits, notifications and tool traces from events; never from prose", () => {
    const r = rec("a", "buy milk");
    r.events.push(
      { at: "t", kind: "file_change", paths: ["shopping list.md"] },
      { at: "t", kind: "file_change", paths: ["shopping list.md", "2026-08-25.md"] },
      { at: "t", kind: "notify", text: "Reminder: gym\nlong body" },
      { at: "t", kind: "info", text: "opened ideas/foo.md" },
      { at: "t", kind: "info", text: "codex exited 1: boom" },
    );
    expect(effectsOf(r)).toEqual([
      "edited shopping list.md, 2026-08-25.md",
      "notified: Reminder: gym",
      "opened ideas/foo.md",
    ]);
  });
  it("shows a still-pending proposal", () => {
    const r = rec("a", "new note for X", undefined, {
      pendingAction: { kind: "create_note", path: "ideas/x.md", title: "X" },
    });
    expect(effectsOf(r)).toEqual(["proposed note ideas/x.md (awaiting my confirm)"]);
  });
});

describe("recapOf", () => {
  it("prefers the wrap_up recap", () => {
    expect(recapOf(rec("a", "q", undefined, { recap: "Answered: 3 todos open" }))).toBe("Answered: 3 todos open");
  });
  it("backfills from the last agent message's first line", () => {
    expect(recapOf(rec("a", "q"))).toBe("Done — added it.");
    expect(recapOf(rec("a", "q", undefined, { summary: "Summary wins", events: [] }))).toBe("Summary wins");
  });
});

describe("renderExchange", () => {
  it("is git-log shaped: header, follow-ups, effects, recap", () => {
    const r = rec("a", "buy milk", "2026-08-25T20:00:00Z", { recap: "Added milk to shopping list" });
    r.turns.push({ at: "2026-08-25T20:01:00Z", text: "also eggs" });
    r.events.push({ at: "t", kind: "file_change", paths: ["shopping list.md"] });
    expect(renderExchange(r, TZ)).toBe(
      [
        "2026-08-25 20:00  buy milk",
        "  + also eggs",
        "  → edited shopping list.md",
        "  ↩ Added milk to shopping list",
      ].join("\n"),
    );
  });
  it("flags reverted and failed runs", () => {
    expect(renderExchange(rec("a", "x", undefined, { status: "reverted" }), TZ)).toContain("(I reverted this)");
    expect(renderExchange(rec("a", "x", undefined, { status: "error" }), TZ)).toContain("(failed)");
  });
});

describe("selectRecent / renderRecent", () => {
  const mk = (i: number, extra: Partial<RunRecord> = {}) =>
    rec(`r${i}`, `request ${i}`, `2026-08-25T${String(i).padStart(2, "0")}:00:00Z`, extra);
  it("keeps only settled bar runs, excludes the current one, caps at the limit, oldest first", () => {
    const runs = [
      mk(23, { initiator: "scheduled" }),
      mk(22, { status: "running" }),
      mk(21, { status: "canceled" }),
      mk(20, { initiator: "system" }),
      ...Array.from({ length: 15 }, (_, i) => mk(19 - i)),
    ];
    const picked = selectRecent(runs, "r19", 10);
    expect(picked.map((r) => r.id)).toEqual(["r9", "r10", "r11", "r12", "r13", "r14", "r15", "r16", "r17", "r18"]);
  });
  it("renders empty when there is nothing", () => {
    expect(renderRecent([], undefined, 10, TZ)).toBe("");
  });
  it("renders one block per exchange", () => {
    const out = renderRecent([mk(2), mk(1)], undefined, 10, TZ);
    expect(out.indexOf("request 1")).toBeLessThan(out.indexOf("request 2"));
    expect(out.split("\n").filter((l) => !l.startsWith("  ")).length).toBe(2);
  });
});
