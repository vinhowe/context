import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { runCli } from "./cli.ts";
import { cleanGitEnv, IssueStore } from "./store.ts";

it("compares queue history without changing verification rounds or treating a matching title as proof", () => {
  const cwd = mkdtempSync(join(tmpdir(), "issues-history-"));
  try {
    const env = {
      ...cleanGitEnv(),
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    };
    const git = (...args: string[]) => execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
    const commit = (text: string, subject: string) => {
      writeFileSync(join(cwd, "file"), text);
      git("add", "file");
      git("commit", "-qm", subject);
      return git("rev-parse", "HEAD");
    };
    git("init", "-q", "-b", "main");
    const base = commit("base\n", "base");
    const current = commit("one two\n", "fix");
    git("switch", "-qc", "topic", base);
    git("commit", "-q", "--allow-empty", "-m", "independent work");
    const rewritten = commit("one two\n", "fix");
    git("switch", "-qc", "different", base);
    const other = commit("onetwo\n", "fix");

    const store = new IssueStore(join(cwd, "issues"));
    let output = "";
    const run = (...args: string[]) =>
      runCli(args, { cwd, dir: store.dir, out: (s) => (output = s), err: (s) => (output = s) });
    const queue = (label: string, sha?: string, blocker?: string) => {
      expect(run("add", label, "--app", "test", ...(blocker ? ["--blocked-by", blocker] : []))).toBe(0);
      const id = output.split(" ")[0]!;
      expect(
        run(
          "verify",
          id,
          "--allow-unmerged",
          "--note",
          "change",
          "--proof",
          "tests",
          ...(sha ? ["--commit", sha] : []),
        ),
      ).toBe(0);
      return id;
    };
    const a = queue("reachable", base.slice(0, 8));
    const b = queue("new hash", rewritten, a);
    const c = queue("whitespace matters", other, b);
    const d = queue("unknown", "0000000000000000000000000000000000000000", c);
    const e = queue("no evidence revision", undefined, d);
    const before = readFileSync(store.opsPath);
    expect(run("vq", "--against", "main", "--json")).toBe(0);
    expect(JSON.parse(output)).toEqual({
      target: current,
      shallow: false,
      rows: [
        { id: a, recorded: base.slice(0, 8), status: "ancestor", matched: base },
        { id: b, recorded: rewritten, status: "patch-match", matched: current },
        { id: c, recorded: other, status: "unmatched" },
        { id: d, recorded: "0000000000000000000000000000000000000000", status: "unresolved" },
        { id: e, recorded: null, status: "unrecorded" },
      ],
    });
    expect(run("vq", "--against", "main", "--app", "unknown")).toBe(0);
    expect(output).toContain("(none)");
    expect(run("vq", "--against", "main")).toBe(0);
    expect(output).toContain(`matches ${current.slice(0, 10)}`);
    expect(run("vq", "--against", "missing-ref")).toBe(1);
    expect(run("vq", "--against")).toBe(1);
    expect(run("vq", "--json")).toBe(0);
    expect(JSON.parse(output)).toBeInstanceOf(Array);
    expect(readFileSync(store.opsPath)).toEqual(before);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
