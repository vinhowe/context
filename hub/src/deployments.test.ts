import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHub, type Hub } from "./hub.js";

const dirs: string[] = [];
const hubs: Hub[] = [];

afterEach(async () => {
  await Promise.all(hubs.splice(0).map((h) => h.close()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeGitRepo() {
  const repo = mkdtempSync(join(tmpdir(), "hub-ancestry-git-"));
  dirs.push(repo);
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: repo,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: "test@example.com",
      },
    }).trim();
  git("init", "-b", "main");
  const commit = (file: string, text: string, msg: string) => {
    writeFileSync(join(repo, file), text);
    git("add", file);
    git("commit", "-m", msg);
    return git("rev-parse", "HEAD");
  };
  const c1 = commit("a.txt", "1\n", "c1");
  const c2 = commit("a.txt", "2\n", "c2");
  const c3 = commit("a.txt", "3\n", "c3");
  return { gitDir: join(repo, ".git"), c1, c2, c3 };
}

async function startHubWithGit(gitDir: string, issuesDir?: string) {
  const dir = mkdtempSync(join(tmpdir(), "hub-dep-"));
  const storeDir = issuesDir ?? mkdtempSync(join(tmpdir(), "hub-dep-issues-"));
  dirs.push(dir);
  if (!issuesDir) dirs.push(storeDir);
  const h = await createHub({ dir, issuesDir: storeDir, gitDir, port: 0, host: "127.0.0.1", log: () => undefined });
  hubs.push(h);
  return { base: `http://127.0.0.1:${h.port}`, issuesDir: storeDir };
}

describe("hub deployments & git-ancestry verify status", () => {
  it("computes live, staged, not_deployed, and unknown across sidebar, canvas-web, and canvas-ipad", async () => {
    const { gitDir, c1, c2, c3 } = makeGitRepo();
    const { base, issuesDir } = await startHubWithGit(gitDir);

    // Report deployments: sidebar running c1 with c2 staged; canvas-ipad running c1; canvas-web unreported.
    const postDep = (body: unknown) =>
      fetch(`${base}/issues/deployments`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    expect((await postDep({ app: "sidebar", device: "photon", runningSha: c1, stagedSha: c2 })).status).toBe(200);
    expect((await postDep({ app: "canvas-ipad", device: "muon", runningSha: c1 })).status).toBe(200);
    expect((await postDep({ app: "sidebar", runningSha: "not-a-sha" })).status).toBe(400);

    const ops = [
      {
        opId: "o1",
        at: "2026-11-28T01:00:00Z",
        actor: "vin",
        device: "photon",
        issueId: "i-live",
        type: "create",
        title: "Live sidebar fix",
        app: "sidebar",
      },
      {
        opId: "o2",
        at: "2026-11-28T01:01:00Z",
        actor: "agent",
        device: "neutron",
        issueId: "i-live",
        type: "update",
        status: "verify",
        commit: c1,
      },
      {
        opId: "o3",
        at: "2026-11-28T01:02:00Z",
        actor: "vin",
        device: "photon",
        issueId: "i-staged",
        type: "create",
        title: "Staged agents fix",
        app: "agents",
      },
      {
        opId: "o4",
        at: "2026-11-28T01:03:00Z",
        actor: "agent",
        device: "neutron",
        issueId: "i-staged",
        type: "update",
        status: "verify",
        commit: c2,
      },
      {
        opId: "o5",
        at: "2026-11-28T01:04:00Z",
        actor: "vin",
        device: "muon",
        issueId: "i-ipad",
        type: "create",
        title: "Not installed on iPad",
        app: "canvas-ipad",
      },
      {
        opId: "o6",
        at: "2026-11-28T01:05:00Z",
        actor: "agent",
        device: "neutron",
        issueId: "i-ipad",
        type: "update",
        status: "verify",
        commit: c3,
      },
      {
        opId: "o7",
        at: "2026-11-28T01:06:00Z",
        actor: "vin",
        device: "photon",
        issueId: "i-web",
        type: "create",
        title: "Canvas web unknown",
        app: "canvas",
      },
      {
        opId: "o8",
        at: "2026-11-28T01:07:00Z",
        actor: "agent",
        device: "neutron",
        issueId: "i-web",
        type: "update",
        status: "verify",
        commit: c2,
      },
    ];
    expect((await fetch(`${base}/issues/ops`, { method: "POST", body: JSON.stringify({ ops }) })).status).toBe(200);

    const res = (await fetch(`${base}/issues/verify-status`).then((r) => r.json())) as {
      statuses: Record<string, { state: string; targetApp: string }>;
    };
    expect(res.statuses["i-live"]).toMatchObject({ state: "live", targetApp: "sidebar" });
    expect(res.statuses["i-staged"]).toMatchObject({ state: "staged", targetApp: "sidebar" });
    expect(res.statuses["i-ipad"]).toMatchObject({ state: "not_deployed", targetApp: "canvas-ipad" });
    expect(res.statuses["i-web"]).toMatchObject({ state: "unknown", targetApp: "canvas-web" });

    // Viewer query params override sidebar's runningSha cleanly (e.g. after restarting onto c2).
    const afterRestart = (await fetch(`${base}/issues/verify-status?runningSha=${c2}`).then((r) => r.json())) as {
      statuses: Record<string, { state: string }>;
    };
    expect(afterRestart.statuses["i-staged"]?.state).toBe("live");

    // Deployments persist across hub restarts.
    const second = await startHubWithGit(gitDir, issuesDir);
    const persisted = (await fetch(`${second.base}/issues/deployments`).then((r) => r.json())) as {
      deployments: { app: string; runningSha: string }[];
    };
    expect(persisted.deployments.map((d) => d.app).sort()).toEqual(["canvas-ipad", "sidebar"]);
  });
});
