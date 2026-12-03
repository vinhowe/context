import { execFileSync } from "node:child_process";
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
    expect(
      run(["verify", id1, "--note", "-", "--proof", "pnpm check (all green)", "--actor", "agent:1"], verifyNote),
    ).toBe(0);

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

  it("rejects verify without note or round-scoped proof, ignoring create and before-only shots", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T00:00:00.000Z"));
    const dir = makeTemp("issues-cli-attach-");
    const work = makeTemp("issues-cli-attach-work-");
    const out: string[] = [];
    const err: string[] = [];
    const run = (argv: string[]) => {
      vi.advanceTimersByTime(10);
      return runCli(argv, { cwd: work, dir, out: (s) => out.push(s), err: (s) => err.push(s) });
    };

    const reported = join(work, "reported.png");
    const before = join(work, "before.png");
    const after = join(work, "after.png");
    writeFileSync(reported, "png-reported");
    writeFileSync(before, "png-before");
    writeFileSync(after, "png-after");

    // Reporter's create attachment must NOT satisfy verification proof.
    expect(run(["add", "Visual bug", "--app", "canvas", "--attach", reported, "--actor", "vin"])).toBe(0);
    const id1 = out.at(-1)!.split(/\s+/)[0]!;

    expect(run(["verify", id1, "--actor", "agent:1"])).toBe(1);
    expect(err.at(-1)).toContain("verify requires --note");

    expect(run(["verify", id1, "--note", "Done", "--actor", "agent:1"])).toBe(1);
    expect(err.at(-1)).toContain("verify requires proof for this round");

    // A lone "before" attachment does not count as after proof either.
    expect(run(["attach", id1, before, "--caption", "web before", "--actor", "agent:1"])).toBe(0);
    expect(run(["verify", id1, "--note", "Done", "--actor", "agent:1"])).toBe(1);
    expect(err.at(-1)).toContain("verify requires proof for this round");

    // Attaching an "after" shot succeeds and records round attachments on the verification entry.
    expect(
      run([
        "verify",
        id1,
        "--note",
        "Attached proofs",
        "--attach",
        after,
        "--caption",
        "web after",
        "--actor",
        "agent:1",
      ]),
    ).toBe(0);
    const issue = new IssueStore(dir).project().get(id1)!;
    expect(issue.status).toBe("verify");
    expect(issue.attachments.map((a) => a.caption)).toEqual([undefined, "web before", "web after"]);
    expect(issue.verifications?.[0]?.attachments?.map((a) => a.caption)).toEqual(["web before", "web after"]);
  });

  it("resets round proof on reject and accepts --proof or pre-attached round shots", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T00:00:00.000Z"));
    const dir = makeTemp("issues-cli-rounds-");
    const work = makeTemp("issues-cli-rounds-work-");
    const out: string[] = [];
    const err: string[] = [];
    const run = (argv: string[]) => {
      vi.advanceTimersByTime(10);
      return runCli(argv, { cwd: work, dir, out: (s) => out.push(s), err: (s) => err.push(s) });
    };

    const after1 = join(work, "after1.png");
    const after2 = join(work, "after2.png");
    writeFileSync(after1, "png-after-1");
    writeFileSync(after2, "png-after-2");

    expect(run(["add", "Multi-round bug", "--actor", "vin"])).toBe(0);
    const id = out.at(-1)!.split(/\s+/)[0]!;
    expect(
      run(["verify", id, "--note", "Round 1", "--attach", after1, "--caption", "after", "--actor", "agent:1"]),
    ).toBe(0);

    // Rejecting resets the round so round 1's after shot cannot satisfy round 2.
    expect(run(["reject", id, "--note", "Still clipped", "--actor", "vin"])).toBe(0);
    expect(run(["verify", id, "--note", "Second try", "--actor", "agent:1"])).toBe(1);
    expect(err.at(-1)).toContain("verify requires proof for this round");

    // Non-visual --proof works cleanly and is rendered by `show`.
    expect(
      run([
        "verify",
        id,
        "--note",
        "Second try",
        "--proof",
        "cargo test -p canvas-layout (12/12)",
        "--actor",
        "agent:1",
      ]),
    ).toBe(0);
    const afterRound2 = new IssueStore(dir).project().get(id)!;
    expect(afterRound2.verifications).toHaveLength(2);
    expect(afterRound2.verifications?.[1]?.proof).toBe("cargo test -p canvas-layout (12/12)");
    expect(afterRound2.verifications?.[1]?.attachments).toBeUndefined();

    expect(run(["show", id])).toBe(0);
    expect(out.at(-1)).toContain("  proof: cargo test -p canvas-layout (12/12)");

    // Pre-attaching an after shot in the same round via `issue attach` also satisfies `verify`.
    expect(run(["reject", id, "--note", "Check spacing", "--actor", "vin"])).toBe(0);
    expect(run(["attach", id, after2, "--caption", "after", "--actor", "agent:1"])).toBe(0);
    expect(run(["verify", id, "--note", "Adjusted spacing", "--actor", "agent:1"])).toBe(0);
    const afterRound3 = new IssueStore(dir).project().get(id)!;
    expect(afterRound3.verifications?.[2]?.attachments?.map((a) => a.caption)).toEqual(["after"]);
  });

  it("rejects verify --commit when the commit is not an ancestor of main unless --allow-unmerged is passed", () => {
    const dir = makeTemp("issues-cli-main-");
    const repo = makeTemp("issues-cli-repo-");
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    };
    for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX"]) delete env[k];
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8", env }).trim();

    git("init", "-b", "main");
    writeFileSync(join(repo, "a.txt"), "base\n");
    git("add", "a.txt");
    git("commit", "-m", "base");
    const mainSha = git("rev-parse", "HEAD");

    git("checkout", "-b", "fix/unmerged");
    writeFileSync(join(repo, "a.txt"), "feature\n");
    git("add", "a.txt");
    git("commit", "-m", "unmerged");
    const unmergedSha = git("rev-parse", "HEAD");

    const out: string[] = [];
    const err: string[] = [];
    const run = (argv: string[]) => runCli(argv, { cwd: repo, dir, out: (s) => out.push(s), err: (s) => err.push(s) });

    expect(run(["add", "Ancestry check", "--actor", "vin"])).toBe(0);
    const id = out.at(-1)!.split(/\s+/)[0]!;

    // Pre-rebase / unmerged worktree commit must be rejected by default.
    expect(run(["verify", id, "--commit", unmergedSha, "--note", "Fixed", "--proof", "tests green"])).toBe(1);
    expect(err.at(-1)).toContain("is not an ancestor of main");

    // Explicit --allow-unmerged overrides for deliberate WIP verification.
    expect(
      run(["verify", id, "--commit", unmergedSha, "--allow-unmerged", "--note", "WIP", "--proof", "tests green"]),
    ).toBe(0);

    // Merged main commit passes without override.
    expect(run(["verify", id, "--commit", mainSha, "--note", "Merged", "--proof", "tests green"])).toBe(0);
  });
});
