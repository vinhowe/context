import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { detectActor } from "./actor.ts";
import { runCli } from "./cli.ts";
import { syncIssuesWithGit } from "./git-sync.ts";
import { affectedDependents, readyIssues, upstreamProblems, verifyQueue, wouldCreateCycle } from "./graph.ts";
import { projectIssues } from "./project.ts";
import { cleanGitEnv, currentGitCommit, isGitCommitOnMain, IssueStore, resolveIssuesDir } from "./store.ts";
import { ISSUE_ID_PREFIX, type IssueOp } from "./types.ts";
import { parseIssueOp } from "./validate.ts";

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeTemp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

type TestOpInput = { [K in IssueOp["type"]]: Omit<Extract<IssueOp, { type: K }>, "actor" | "device"> }[IssueOp["type"]];
const mkOp = (partial: TestOpInput): IssueOp => ({ actor: "vin", device: "neutron", ...partial });

describe("issues projection & dependency graph", () => {
  it("keeps later ideas out of ready and unblocks downstream optimistically on verify", () => {
    const ops: IssueOp[] = [
      mkOp({
        opId: "o1",
        at: "2026-11-26T10:00:00Z",
        issueId: "i-111111",
        type: "create",
        title: "Base fix",
        app: "canvas",
      }),
      mkOp({
        opId: "o2",
        at: "2026-11-26T10:01:00Z",
        issueId: "i-222222",
        type: "create",
        title: "Follow-up polish",
        app: "canvas",
        blockedBy: ["i-111111"],
      }),
      mkOp({
        opId: "o3",
        at: "2026-11-26T10:02:00Z",
        issueId: "i-333333",
        type: "create",
        title: "Future wish",
        status: "later",
        app: "canvas",
      }),
    ];

    const initial = projectIssues(ops);
    expect(readyIssues(initial).map((i) => i.id)).toEqual(["i-111111"]);

    ops.push(
      mkOp({
        opId: "o4",
        at: "2026-11-26T10:05:00Z",
        issueId: "i-111111",
        type: "update",
        status: "verify",
        note: "Fixed in abc123",
        commit: "abc123",
      }),
    );

    const afterVerify = projectIssues(ops);
    expect(readyIssues(afterVerify).map((i) => i.id)).toEqual(["i-222222"]);
    expect(verifyQueue(afterVerify).map((i) => i.id)).toEqual(["i-111111"]);
  });

  it("flags active/verify dependents stale and re-blocks open ones when verification is rejected", () => {
    const ops: IssueOp[] = [
      mkOp({ opId: "o1", at: "2026-11-26T10:00:00Z", issueId: "i-a", type: "create", title: "Root bug" }),
      mkOp({
        opId: "o2",
        at: "2026-11-26T10:01:00Z",
        issueId: "i-b",
        type: "create",
        title: "Open child",
        blockedBy: ["i-a"],
      }),
      mkOp({
        opId: "o3",
        at: "2026-11-26T10:02:00Z",
        issueId: "i-c",
        type: "create",
        title: "Verify child",
        blockedBy: ["i-a"],
      }),
      mkOp({
        opId: "o4",
        at: "2026-11-26T10:03:00Z",
        issueId: "i-d",
        type: "create",
        title: "Closed grandchild",
        blockedBy: ["i-c"],
      }),
      mkOp({ opId: "o5", at: "2026-11-26T10:04:00Z", issueId: "i-a", type: "update", status: "verify" }),
      mkOp({ opId: "o6", at: "2026-11-26T10:05:00Z", issueId: "i-c", type: "update", status: "verify" }),
      mkOp({ opId: "o7", at: "2026-11-26T10:06:00Z", issueId: "i-d", type: "update", status: "closed" }),
    ];

    const beforeReject = projectIssues(ops);
    // Topological order: prerequisite i-a always appears before dependent i-c.
    expect(verifyQueue(beforeReject).map((i) => i.id)).toEqual(["i-a", "i-c"]);
    expect(readyIssues(beforeReject).map((i) => i.id)).toEqual(["i-b"]);

    // User rejects i-a after i-c reached verify and i-d was closed.
    ops.push(
      mkOp({
        opId: "o8",
        at: "2026-11-26T10:10:00Z",
        issueId: "i-a",
        type: "update",
        status: "open",
        note: "still clips on iPad",
      }),
    );

    const afterReject = projectIssues(ops);
    expect(readyIssues(afterReject).map((i) => i.id)).toEqual(["i-a"]);
    const c = afterReject.get("i-c")!;
    expect(upstreamProblems(c, afterReject)).toEqual([
      { blockerId: "i-a", title: "Root bug", status: "open", reopenNote: "still clips on iPad" },
    ]);

    const impact = affectedDependents("i-a", afterReject);
    expect(impact.reblocked.map((i) => i.id)).toEqual(["i-b"]);
    expect(impact.stale.map((i) => i.id)).toEqual(["i-c"]);
    expect(impact.closed.map((i) => i.id)).toEqual(["i-d"]);
  });

  it("detects dependency cycles and rejects malformed ops", () => {
    const issues = projectIssues([
      mkOp({ opId: "o1", at: "2026-11-26T10:00:00Z", issueId: "i-1", type: "create", title: "One" }),
      mkOp({
        opId: "o2",
        at: "2026-11-26T10:01:00Z",
        issueId: "i-2",
        type: "create",
        title: "Two",
        blockedBy: ["i-1"],
      }),
    ]);
    expect(wouldCreateCycle(issues, "i-1", "i-2")).toBe(true);
    expect(wouldCreateCycle(issues, "i-1", "i-1")).toBe(true);
    expect(wouldCreateCycle(issues, "i-2", "i-1")).toBe(false);
    expect(parseIssueOp({ nope: true })).toBeNull();
    expect(
      parseIssueOp({ opId: "o", at: "t", actor: "a", device: "d", issueId: "i", type: "create", title: "" }),
    ).toBeNull();
  });

  it("supports updating and clearing an issue's app field via update ops", () => {
    const setOp = parseIssueOp(
      mkOp({ opId: "o2", at: "2026-11-26T10:01:00Z", issueId: "i-1", type: "update", app: "canvas-ipad" }),
    );
    const clearOp = parseIssueOp(
      mkOp({ opId: "o3", at: "2026-11-26T10:02:00Z", issueId: "i-1", type: "update", app: null }),
    );
    expect(setOp).not.toBeNull();
    expect(clearOp).not.toBeNull();

    const createOp = mkOp({
      opId: "o1",
      at: "2026-11-26T10:00:00Z",
      issueId: "i-1",
      type: "create",
      title: "App update test",
      app: "canvas",
    });

    expect(projectIssues([createOp, setOp!]).get("i-1")?.app).toBe("canvas-ipad");
    expect(projectIssues([createOp, setOp!, clearOp!]).get("i-1")?.app).toBeUndefined();
  });
});

describe("IssueStore, assets, CLI, and git plumbing sync across worktrees", () => {
  it("appends idempotently, stores content-addressed attachments, and drives the CLI workflow", () => {
    const dir = makeTemp("issues-store-");
    const imgPath = join(dir, "shot.png");
    const imgBytes = Buffer.from("fake-png-bytes");
    writeFileSync(imgPath, imgBytes);

    const outputs: string[] = [];
    const errors: string[] = [];
    const run = (...argv: string[]) =>
      runCli(argv, { cwd: dir, dir, out: (s) => outputs.push(s), err: (s) => errors.push(s) });

    expect(run("add", "Button clips at 340px", "--app", "sidebar", "--attach", imgPath)).toBe(0);
    const id = outputs.at(-1)!.split(/\s+/)[0]!;
    expect(run("ready", "--app", "sidebar")).toBe(0);
    expect(outputs.at(-1)).toContain(id);

    // Agent default (`done` / `verify`) moves to verify, not closed.
    expect(
      run(
        "done",
        id.slice(ISSUE_ID_PREFIX.length),
        "--note",
        "Fixed width",
        "--proof",
        "pnpm -C apps/sidebar test",
        "--commit",
        "deadbee",
      ),
    ).toBe(0);
    expect(outputs.at(-1)).toBe(`${id} -> verify`);

    expect(run("show", id)).toBe(0);
    const sha = createHash("sha256").update(imgBytes).digest("hex");
    expect(outputs.at(-1)).toContain(`${sha}.png`);
    expect(readFileSync(join(dir, "assets", `${sha}.png`)).equals(imgBytes)).toBe(true);

    expect(run("close", id)).toBe(0);
    expect(outputs.at(-1)).toBe(`${id} -> closed`);
    expect(errors).toEqual([]);
  });

  it("shares one universal store across linked worktrees and syncs to refs/heads/issues without dirtying HEAD", () => {
    const repo = makeTemp("issues-git-");
    const wt = join(makeTemp("issues-wt-"), "feature");
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    };
    for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX"]) delete env[k];
    const gitIn = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env });

    gitIn(repo, "init", "-b", "main");
    gitIn(repo, "config", "user.name", "Test");
    gitIn(repo, "config", "user.email", "test@example.com");
    writeFileSync(join(repo, "README.md"), "hello\n");
    gitIn(repo, "add", "README.md");
    gitIn(repo, "commit", "-m", "init");
    gitIn(repo, "worktree", "add", "-b", "feat", wt);

    const mainDir = resolveIssuesDir(repo, {});
    const wtDir = resolveIssuesDir(wt, {});
    expect(wtDir).toBe(mainDir);

    const store = new IssueStore(wtDir);
    store.append([
      mkOp({ opId: "o1", at: "2026-11-26T10:00:00Z", issueId: "ctx-abc123", type: "create", title: "From worktree" }),
    ]);

    const res = syncIssuesWithGit({ gitCommonDir: join(repo, ".git"), store });
    expect(res.committed).toBe(1);
    expect(res.commitSha).toBeTruthy();

    // Working trees stay completely clean; ref holds ops.jsonl.
    expect(gitIn(repo, "status", "--porcelain").trim()).toBe("");
    expect(gitIn(wt, "status", "--porcelain").trim()).toBe("");
    const fromGit = gitIn(repo, "show", "refs/heads/issues:ops.jsonl");
    expect(fromGit).toContain("From worktree");

    // Re-syncing into a fresh local store pulls ops back from the git ref.
    const freshStore = new IssueStore(makeTemp("issues-fresh-"));
    const pulled = syncIssuesWithGit({ gitCommonDir: join(repo, ".git"), store: freshStore });
    expect(pulled.pulled).toBe(1);
    expect(freshStore.project().get("ctx-abc123")?.title).toBe("From worktree");
  });

  it("stores copy review decisions in the same op log and applies them to copy/catalog.toml", () => {
    const dir = makeTemp("issues-copy-");
    const catalogPath = join(dir, "catalog.toml");
    writeFileSync(
      catalogPath,
      ['[entries."sidebar.mode.normal"]', 'status = "draft"', 'template = "NORMAL"', ""].join("\n"),
      "utf8",
    );

    const store = new IssueStore(dir);
    store.append([
      mkOp({
        opId: "op-c1",
        at: "2026-11-26T12:00:00Z",
        type: "copy",
        copyId: "sidebar.mode.normal",
        status: "approved",
        template: "Normal",
        app: "sidebar",
      }),
      mkOp({
        opId: "op-c2",
        at: "2026-11-26T12:01:00Z",
        type: "copy",
        copyId: "other.branch.only",
        status: "approved",
        template: "Other",
      }),
    ]);

    expect(store.project().size).toBe(0);
    expect(store.projectCopy().get("sidebar.mode.normal")?.status).toBe("approved");

    const outputs: string[] = [];
    expect(runCli(["apply-copy", catalogPath], { dir, out: (s) => outputs.push(s) })).toBe(0);
    expect(outputs[0]).toContain("updated 1 entries");
    expect(outputs[0]).toContain("1 not in this catalog");
    const written = readFileSync(catalogPath, "utf8");
    expect(written).toContain('status = "approved"');
    expect(written).toContain('template = "Normal"');
  });

  it("identifies agent/subagent actors uniquely and preserves session + transcript provenance", () => {
    const ag = detectActor({
      ANTIGRAVITY_CONVERSATION_ID: "90b98570-c440-4706-a155-8cf0f984a6e5",
      ANTIGRAVITY_APP_DATA_DIR: "/home/user/.gemini/antigravity",
    });
    expect(ag).toEqual({
      actor: "antigravity:90b98570",
      session: "90b98570-c440-4706-a155-8cf0f984a6e5",
      transcript:
        "/home/user/.gemini/antigravity/brain/90b98570-c440-4706-a155-8cf0f984a6e5/.system_generated/logs/transcript.jsonl",
    });

    expect(detectActor({ CLAUDE_SESSION_ID: "abcdef12-9999" })).toEqual({
      actor: "claude:abcdef12",
      session: "abcdef12-9999",
    });
    expect(detectActor({ CODEX_THREAD_ID: "deadbeef-0000" })).toEqual({
      actor: "codex:deadbeef",
      session: "deadbeef-0000",
    });
    expect(detectActor({ CONTEXT_ACTOR: "agent:custom", CONTEXT_TRANSCRIPT: "/tmp/t.jsonl" })).toEqual({
      actor: "agent:custom",
      transcript: "/tmp/t.jsonl",
    });

    const dir = makeTemp("issues-prov-");
    const outputs: string[] = [];
    const run = (...argv: string[]) =>
      runCli(argv, { cwd: dir, dir, out: (s) => outputs.push(s), err: () => undefined });
    expect(run("add", "Provenance test", "--actor", "vin")).toBe(0);
    const id = outputs.at(-1)!.split(/\s+/)[0]!;
    expect(
      run(
        "done",
        id,
        "--actor",
        "antigravity:90b98570",
        "--session",
        "90b98570-c440",
        "--transcript",
        "/tmp/transcript.jsonl",
        "--note",
        "Fixed cleanly",
        "--proof",
        "vitest (all passing)",
        "--commit",
        "abc1234",
      ),
    ).toBe(0);
    expect(run("show", id)).toBe(0);
    const detail = outputs.at(-1)!;
    expect(detail).toContain("antigravity:90b98570 (abc1234): Fixed cleanly");
    expect(detail).toContain("session: 90b98570-c440");
    expect(detail).toContain("transcript: /tmp/transcript.jsonl");
  });

  it("tracks per-verification commit SHAs across reopen bounces and resolves HEAD", () => {
    const repo = makeTemp("issues-verify-commit-");
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    };
    for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX"]) delete env[k];
    const gitIn = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8", env }).trim();
    gitIn("init", "-b", "main");
    writeFileSync(join(repo, "a.txt"), "v1\n");
    gitIn("add", "a.txt");
    gitIn("commit", "-m", "v1");
    const sha1 = gitIn("rev-parse", "HEAD");

    const dir = makeTemp("issues-verify-store-");
    const outputs: string[] = [];
    const run = (...argv: string[]) =>
      runCli(argv, { cwd: repo, dir, out: (s) => outputs.push(s), err: () => undefined });

    expect(run("add", "Bounce test", "--actor", "vin")).toBe(0);
    const id = outputs.at(-1)!.split(/\s+/)[0]!;
    const store = new IssueStore(dir);
    expect(store.project().get(id)?.context?.commit).toBe(sha1);

    // First verify with --commit HEAD, --note, and --proof.
    expect(
      run("verify", id, "--commit", "HEAD", "--note", "First fix", "--proof", "unit tests", "--actor", "agent:1"),
    ).toBe(0);
    let projected = store.project().get(id)!;
    expect(projected.verifiedCommit).toBe(sha1);
    expect(projected.verifications).toHaveLength(1);
    expect(projected.verifications?.[0]?.commit).toBe(sha1);

    // Reject, make a second commit, and re-verify with a note.
    expect(run("reject", id, "--note", "Still flaky", "--actor", "vin")).toBe(0);
    writeFileSync(join(repo, "a.txt"), "v2\n");
    gitIn("add", "a.txt");
    gitIn("commit", "-m", "v2");
    const sha2 = gitIn("rev-parse", "HEAD");

    expect(
      run("verify", id, "--commit", sha2, "--note", "Fixed race", "--proof", "20x repeat test", "--actor", "agent:2"),
    ).toBe(0);
    projected = store.project().get(id)!;
    expect(projected.verifiedCommit).toBe(sha2);
    expect(projected.verifications).toHaveLength(2);
    expect(projected.verifications?.map((v) => v.commit)).toEqual([sha1, sha2]);

    expect(run("show", id)).toBe(0);
    expect(outputs.at(-1)).toContain(`verified: ${projected.verifiedAt} (${sha2}) [round 2]`);
  });

  it("ignores inherited GIT_DIR/GIT_INDEX_FILE hook env vars when inspecting a target repo cwd", () => {
    const repo = makeTemp("issues-hook-env-");
    const env: NodeJS.ProcessEnv = {
      ...cleanGitEnv(),
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    };
    const gitIn = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8", env }).trim();
    gitIn("init", "-b", "main");
    writeFileSync(join(repo, "a.txt"), "hook\n");
    gitIn("add", "a.txt");
    gitIn("commit", "-m", "init");
    const sha = gitIn("rev-parse", "HEAD");

    const prevDir = process.env.GIT_DIR;
    const prevIndex = process.env.GIT_INDEX_FILE;
    process.env.GIT_DIR = "/nonexistent-parent-git";
    process.env.GIT_INDEX_FILE = "/nonexistent-parent-index";
    try {
      expect(currentGitCommit(repo)).toBe(sha);
      expect(isGitCommitOnMain(sha, repo)).toBe(true);
      expect(resolveIssuesDir(repo, {})).toBe(join(repo, ".git", "issues"));
    } finally {
      if (prevDir === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = prevDir;
      if (prevIndex === undefined) delete process.env.GIT_INDEX_FILE;
      else process.env.GIT_INDEX_FILE = prevIndex;
    }
  });
});
