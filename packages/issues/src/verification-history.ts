// Optional local-history view for the verification queue. Never rewrite the SHA the reviewer was given.
import { execFileSync } from "node:child_process";
import { cleanGitEnv } from "./store.ts";
import type { Issue } from "./types.ts";

export type HistoryRow =
  | { id: string; recorded: null; status: "unrecorded" }
  | { id: string; recorded: string; status: "unresolved" | "unmatched" }
  | { id: string; recorded: string; status: "ancestor" | "patch-match"; matched: string };

export function compareVerificationHistory(cwd: string, issues: readonly Issue[], ref: string) {
  const env = { ...cleanGitEnv(), GIT_NO_LAZY_FETCH: "1" };
  const git = (args: string[], input?: Buffer) =>
    execFileSync("git", args, { cwd, env, input, maxBuffer: 32 << 20, stdio: ["pipe", "pipe", "pipe"] });

  function resolveCommit(name: string): string | null {
    try {
      return git(["rev-parse", "--verify", "--end-of-options", `${name}^{commit}`])
        .toString()
        .trim();
    } catch {
      return null;
    }
  }

  const target = resolveCommit(ref);
  if (!target) throw new Error(`Cannot resolve verification target ${ref} to a local commit`);
  const shallow = git(["rev-parse", "--is-shallow-repository"]).toString().trim() === "true";
  const history = git(["log", "--no-show-signature", "-z", "--format=%H %s", target, "--"]).toString();
  const ancestors = new Set<string>();
  const bySubject = new Map<string, string[]>();
  for (const entry of history.split("\0")) {
    if (!entry) continue;
    const space = entry.indexOf(" ");
    const sha = entry.slice(0, space);
    const subject = entry.slice(space + 1);
    ancestors.add(sha);
    const candidates = bySubject.get(subject);
    if (candidates) candidates.push(sha);
    else bySubject.set(subject, [sha]);
  }

  // A rewritten commit is only a candidate. Require both its subject and its whitespace-sensitive
  // first-parent patch to match. Empty diffs provide no evidence, even if their subjects agree.
  function patchId(sha: string): string | undefined {
    const diff = git([
      "diff-tree",
      "--root",
      "--diff-merges=first-parent",
      "--no-commit-id",
      "-p",
      "--binary",
      "--no-renames",
      "--no-ext-diff",
      "--no-textconv",
      sha,
      "--",
    ]);
    return git(["patch-id", "--verbatim"], diff)
      .toString()
      .match(/^[0-9a-f]+/)?.[0];
  }

  const rows = issues.map(({ id, verifiedCommit: recorded }): HistoryRow => {
    if (!recorded) return { id, recorded: null, status: "unrecorded" };
    const sha = /^[0-9a-f]{7,40}$/i.test(recorded) ? resolveCommit(recorded) : null;
    if (!sha?.startsWith(recorded.toLowerCase())) return { id, recorded, status: "unresolved" };
    if (ancestors.has(sha)) return { id, recorded, status: "ancestor", matched: sha };
    const subject = git(["show", "-s", "--no-show-signature", "--format=%s", sha, "--"]).toString().trimEnd();
    const candidates = bySubject.get(subject);
    if (candidates) {
      const patch = patchId(sha);
      const matched = patch && candidates.find((candidate) => patchId(candidate) === patch);
      if (matched) return { id, recorded, status: "patch-match", matched };
    }
    return { id, recorded, status: "unmatched" };
  });
  return { target, shallow, rows };
}

export function formatVerificationHistory(report: ReturnType<typeof compareVerificationHistory>): string {
  const lines = [`History at ${report.target}${report.shallow ? " (shallow checkout)" : ""}`];
  const counts = new Map<string, number>();
  for (const row of report.rows) {
    counts.set(row.status, (counts.get(row.status) ?? 0) + 1);
    const match = row.status === "patch-match" ? ` matches ${row.matched.slice(0, 10)}` : "";
    const sha = row.recorded?.match(/^[a-f0-9]{7,40}$/i)?.[0].slice(0, 10) ?? "";
    lines.push(`${row.id}  ${row.status.padEnd(12)} ${sha}${match}`.trimEnd());
  }
  lines.push([...counts].map(([status, count]) => `${count} ${status}`).join(", ") || "(none)");
  return lines.join("\n");
}
