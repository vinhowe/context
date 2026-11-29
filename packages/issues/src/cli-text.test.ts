import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli } from "./cli.ts";
import { IssueStore } from "./store.ts";

const temps: string[] = [];
function makeTemp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  vi.useRealTimers();
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe("issues CLI multi-line stdin and file inputs", () => {
  it("supports --body -, --body-file, --note -, --note-file, and note <id> -", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-29T00:00:00.000Z"));
    const dir = makeTemp("issues-cli-text-");
    const work = makeTemp("issues-cli-work-");
    const out: string[] = [];
    const err: string[] = [];
    const run = (argv: string[], stdin?: string) => {
      vi.advanceTimersByTime(10);
      return runCli(argv, { cwd: work, dir, out: (s) => out.push(s), err: (s) => err.push(s), stdin });
    };

    expect(
      run(["add", "Body from stdin", "--body", "-", "--actor", "vin"], "Line one\r\n\r\n- bullet a\r\n- bullet b\n"),
    ).toBe(0);
    const id1 = out.at(-1)!.split(/\s+/)[0]!;

    const bodyFile = join(work, "body.md");
    writeFileSync(bodyFile, "From file\n\n- item 1\n");
    expect(run(["add", "Body from file", "--body-file", "body.md", "--actor", "vin"])).toBe(0);
    const id2 = out.at(-1)!.split(/\s+/)[0]!;

    const verifyNote = "Fixed the alignment.\n\n- Updated header layout\n- Verified via pnpm check\n";
    expect(run(["verify", id1, "--note", "-", "--actor", "agent:1"], verifyNote)).toBe(0);

    const noteFile = join(work, "note.md");
    writeFileSync(noteFile, "Follow-up from file\n\n- Checked edge case\n");
    expect(run(["note", id1, "--note-file", "note.md", "--actor", "agent:1"])).toBe(0);
    expect(run(["note", id2, "-", "--actor", "agent:2"], "Standalone stdin note\n- second line\n")).toBe(0);
    expect(run(["close", id2, "--note-file", noteFile, "--actor", "vin"])).toBe(0);

    const store = new IssueStore(dir);
    const issue1 = store.project().get(id1)!;
    const issue2 = store.project().get(id2)!;
    expect(issue1.body).toBe("Line one\n\n- bullet a\n- bullet b");
    expect(issue2.body).toBe("From file\n\n- item 1");
    expect(issue1.notes.map((n) => n.text)).toEqual([
      "Fixed the alignment.\n\n- Updated header layout\n- Verified via pnpm check",
      "Follow-up from file\n\n- Checked edge case",
    ]);
    expect(issue2.notes.map((n) => n.text)).toEqual([
      "Standalone stdin note\n- second line",
      "Follow-up from file\n\n- Checked edge case",
    ]);

    expect(run(["show", id1])).toBe(0);
    const shown = out.at(-1)!;
    expect(shown).toContain(
      "agent:1: Fixed the alignment.\n    \n    - Updated header layout\n    - Verified via pnpm check",
    );
    expect(err).toEqual([]);
  });

  it("rejects conflicting sources, missing files, and empty stdin", () => {
    const dir = makeTemp("issues-cli-err-");
    const work = makeTemp("issues-cli-err-work-");
    const out: string[] = [];
    const err: string[] = [];
    const run = (argv: string[], stdin?: string) =>
      runCli(argv, { cwd: work, dir, out: (s) => out.push(s), err: (s) => err.push(s), stdin });

    expect(run(["add", "Conflict", "--body", "a", "--body-file", "b.md"])).toBe(1);
    expect(err.at(-1)).toContain("cannot combine --body and --body-file");

    expect(run(["add", "Base", "--actor", "vin"])).toBe(0);
    const id = out.at(-1)!.split(/\s+/)[0]!;

    expect(run(["verify", id, "--note", "a", "--note-file", "b.md"])).toBe(1);
    expect(err.at(-1)).toContain("cannot combine --note and --note-file");

    expect(run(["verify", id, "--note", "-"], "   \n\t\n")).toBe(1);
    expect(err.at(-1)).toContain("--note is empty");

    expect(run(["verify", id, "--note-file", "does-not-exist.md"])).toBe(1);
    expect(err.at(-1)).toContain("failed to read --note-file");

    expect(run(["note", id, "inline", "--note-file", "x.md"])).toBe(1);
    expect(err.at(-1)).toContain("one source only");
  });

  it("pairs multiple --attach/--caption flags and warns when verifying a UI issue without screenshots", () => {
    const dir = makeTemp("issues-cli-attach-");
    const work = makeTemp("issues-cli-attach-work-");
    const out: string[] = [];
    const err: string[] = [];
    const run = (argv: string[]) => runCli(argv, { cwd: work, dir, out: (s) => out.push(s), err: (s) => err.push(s) });

    expect(run(["add", "Visual bug", "--app", "canvas", "--actor", "vin"])).toBe(0);
    const id1 = out.at(-1)!.split(/\s+/)[0]!;
    expect(run(["verify", id1, "--note", "Done", "--actor", "agent:1"])).toBe(0);
    expect(err.at(-1)).toContain("WARN: UI issue");

    const before = join(work, "before.png");
    const after = join(work, "after.png");
    writeFileSync(before, "png-before");
    writeFileSync(after, "png-after");
    expect(
      run([
        "verify",
        id1,
        "--note",
        "Attached proofs",
        "--attach",
        before,
        "--caption",
        "web before",
        "--attach",
        after,
        "--caption",
        "web after",
        "--actor",
        "agent:1",
      ]),
    ).toBe(0);
    const issue = new IssueStore(dir).project().get(id1)!;
    expect(issue.attachments.map((a) => a.caption)).toEqual(["web before", "web after"]);
    expect(err).toHaveLength(1);
  });
});
