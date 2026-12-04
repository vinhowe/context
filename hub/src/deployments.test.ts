import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHub, type Hub } from "./hub.ts";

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
  const commit = (files: Record<string, string>, msg: string) => {
    for (const [rel, text] of Object.entries(files)) {
      const full = join(repo, rel);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, text);
      git("add", rel);
    }
    git("commit", "-m", msg);
    return git("rev-parse", "HEAD");
  };
  const c1 = commit({ "packages/agents/src/a.ts": "export const a = 1;\n" }, "c1");
  const c2 = commit({ "packages/agents/src/a.ts": "export const a = 2;\n" }, "c2");
  const c2Web = commit({ "apps/canvas-web/src/w.ts": "export const w = 2;\n" }, "c2-web");
  const c3 = commit({ "apps/canvas-ipad/App.swift": "// v3\n" }, "c3");
  const c4 = commit(
    {
      "apps/sidebar/src/s.ts": "export const s = 4;\n",
      "apps/canvas-web/src/w.ts": "export const w = 4;\n",
    },
    "c4",
  );
  return { gitDir: join(repo, ".git"), c1, c2, c2Web, c3, c4 };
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

function postDep(base: string, body: unknown) {
  return fetch(`${base}/issues/deployments`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function makeVerifyOps(id: string, app: string | undefined, commit?: string, tags?: string[]) {
  const ops: Record<string, unknown>[] = [
    {
      opId: `${id}-create`,
      at: "2026-11-28T01:00:00Z",
      actor: "vin",
      device: "photon",
      issueId: id,
      type: "create",
      title: `Issue ${id}`,
      ...(app ? { app } : {}),
      ...(tags ? { tags } : {}),
    },
    {
      opId: `${id}-verify`,
      at: "2026-11-28T01:01:00Z",
      actor: "agent",
      device: "neutron",
      issueId: id,
      type: "update",
      status: "verify",
      ...(commit ? { commit } : {}),
    },
  ];
  return ops;
}

interface StatusPayload {
  statuses: Record<
    string,
    {
      state: string;
      targetApp: string;
      targets?: { app: string; state: string; runningSha?: string }[];
    }
  >;
}

describe("hub deployments & git-ancestry verify status", () => {
  it("classifies live, staged, unreported-as-not_deployed, and SHA-less legacy as unknown", async () => {
    const { gitDir, c1, c2, c2Web, c3 } = makeGitRepo();
    const { base, issuesDir } = await startHubWithGit(gitDir);

    expect((await postDep(base, { app: "sidebar", device: "photon", runningSha: c1, stagedSha: c2 })).status).toBe(200);
    expect((await postDep(base, { app: "canvas-ipad", device: "muon", runningSha: c1 })).status).toBe(200);
    expect((await postDep(base, { app: "sidebar", runningSha: "not-a-sha" })).status).toBe(400);

    const ops = [
      ...makeVerifyOps("i-live", "sidebar", c1),
      ...makeVerifyOps("i-staged", "agents", c2),
      ...makeVerifyOps("i-ipad-old", "canvas-ipad", c3),
      ...makeVerifyOps("i-web-unreported", "canvas", c2Web),
      ...makeVerifyOps("i-legacy", "sidebar"),
      ...makeVerifyOps("i-bad-sha", "canvas", "deadbeef1234"),
    ];
    expect((await fetch(`${base}/issues/ops`, { method: "POST", body: JSON.stringify({ ops }) })).status).toBe(200);

    const res = (await fetch(`${base}/issues/verify-status`).then((r) => r.json())) as StatusPayload;
    expect(res.statuses["i-live"]).toMatchObject({ state: "live", targetApp: "sidebar" });
    expect(res.statuses["i-staged"]).toMatchObject({ state: "staged", targetApp: "sidebar" });
    expect(res.statuses["i-ipad-old"]).toMatchObject({ state: "not_deployed", targetApp: "canvas-ipad" });
    // Target app with valid fixSha but no recorded deployment yet -> not_deployed (never unknown).
    expect(res.statuses["i-web-unreported"]).toMatchObject({
      state: "not_deployed",
      targetApp: "canvas-web",
      targets: [{ app: "canvas-web", state: "not_deployed" }],
    });
    // Legacy issue without fixSha -> unknown.
    expect(res.statuses["i-legacy"]).toMatchObject({
      state: "unknown",
      targetApp: "sidebar",
      targets: [{ app: "sidebar", state: "unknown" }],
    });
    // Unresolvable SHA with no deployment -> unknown.
    expect(res.statuses["i-bad-sha"]).toMatchObject({ state: "unknown", targetApp: "canvas-web" });

    // Viewer query params override sidebar's runningSha cleanly (e.g. after restarting onto c2).
    const afterRestart = (await fetch(`${base}/issues/verify-status?runningSha=${c2}`).then((r) =>
      r.json(),
    )) as StatusPayload;
    expect(afterRestart.statuses["i-staged"]?.state).toBe("live");

    // Deployments persist across hub restarts.
    const second = await startHubWithGit(gitDir, issuesDir);
    const persisted = (await fetch(`${second.base}/issues/deployments`).then((r) => r.json())) as {
      deployments: { app: string; runningSha: string }[];
    };
    expect(persisted.deployments.map((d) => d.app).sort()).toEqual(["canvas-ipad", "sidebar"]);
  }, 15_000);

  it("derives multi-platform targets from app, tags, and git paths with AND-conjunction state", async () => {
    const { gitDir, c1, c2Web, c4 } = makeGitRepo();
    const { base } = await startHubWithGit(gitDir);

    // canvas-web is live on c2Web; canvas-ipad has not reported any build yet; sidebar runs c1 with c4 staged.
    expect((await postDep(base, { app: "canvas-web", runningSha: c2Web })).status).toBe(200);
    expect((await postDep(base, { app: "sidebar", device: "photon", runningSha: c1, stagedSha: c4 })).status).toBe(200);

    const ops = [
      // Explicitly canvas-ipad, but fix commit c2Web touched apps/canvas-web/.
      ...makeVerifyOps("i-cross", "canvas-ipad", c2Web),
      // Commit c4 touched both apps/sidebar/ and apps/canvas-web/.
      ...makeVerifyOps("i-desktop-web", undefined, c4),
      // Tag adds canvas-ipad alongside commit c1 touching packages/agents/.
      ...makeVerifyOps("i-tagged", undefined, c1, ["canvas-ipad"]),
    ];
    expect((await fetch(`${base}/issues/ops`, { method: "POST", body: JSON.stringify({ ops }) })).status).toBe(200);

    const first = (await fetch(`${base}/issues/verify-status`).then((r) => r.json())) as StatusPayload;
    expect(first.statuses["i-cross"]).toMatchObject({
      state: "not_deployed",
      targetApp: "canvas-ipad",
      targets: [
        { app: "canvas-web", state: "live", runningSha: c2Web },
        { app: "canvas-ipad", state: "not_deployed" },
      ],
    });
    expect(first.statuses["i-desktop-web"]).toMatchObject({
      state: "not_deployed",
      targetApp: "canvas-web",
      targets: [
        { app: "sidebar", state: "staged" },
        { app: "canvas-web", state: "not_deployed" },
      ],
    });
    expect(first.statuses["i-tagged"]).toMatchObject({
      state: "not_deployed",
      targetApp: "canvas-ipad",
      targets: [
        { app: "sidebar", state: "live" },
        { app: "canvas-ipad", state: "not_deployed" },
      ],
    });

    // Once canvas-ipad deploys c2Web and canvas-web deploys c4:
    expect((await postDep(base, { app: "canvas-ipad", device: "muon", runningSha: c2Web })).status).toBe(200);
    expect((await postDep(base, { app: "canvas-web", runningSha: c4 })).status).toBe(200);

    const second = (await fetch(`${base}/issues/verify-status`).then((r) => r.json())) as StatusPayload;
    // Both canvas-web and canvas-ipad are live -> overall live!
    expect(second.statuses["i-cross"]).toMatchObject({
      state: "live",
      targetApp: "canvas-ipad",
      targets: [
        { app: "canvas-web", state: "live" },
        { app: "canvas-ipad", state: "live" },
      ],
    });
    // canvas-web is live on c4, sidebar is staged on c4 -> overall staged with targetApp sidebar!
    expect(second.statuses["i-desktop-web"]).toMatchObject({
      state: "staged",
      targetApp: "sidebar",
      targets: [
        { app: "sidebar", state: "staged" },
        { app: "canvas-web", state: "live" },
      ],
    });
    // Both sidebar (c1) and canvas-ipad (c2, descendant of c1) are live -> overall live!
    expect(second.statuses["i-tagged"]).toMatchObject({
      state: "live",
      targets: [
        { app: "sidebar", state: "live" },
        { app: "canvas-ipad", state: "live" },
      ],
    });
  }, 15_000);

  it("persists runningBranch/stagedBranch and summarizes included verify issues via /issues/build-info", async () => {
    const { gitDir, c1, c2, c2Web, c4 } = makeGitRepo();
    const { base } = await startHubWithGit(gitDir);

    const depRes = await postDep(base, {
      app: "sidebar",
      device: "photon",
      runningSha: c2,
      runningBranch: "fix/build-pill",
      stagedSha: c4,
      stagedBranch: "main",
    });
    expect(depRes.status).toBe(200);
    const depPayload = (await depRes.json()) as {
      deployment: { runningBranch?: string; stagedBranch?: string | null };
    };
    expect(depPayload.deployment).toMatchObject({ runningBranch: "fix/build-pill", stagedBranch: "main" });

    const ops = [
      ...makeVerifyOps("i-s1", "sidebar", c1),
      ...makeVerifyOps("i-s4", "sidebar", c4),
      ...makeVerifyOps("i-web", "canvas-web", c2Web),
    ];
    expect((await fetch(`${base}/issues/ops`, { method: "POST", body: JSON.stringify({ ops }) })).status).toBe(200);

    expect((await fetch(`${base}/issues/build-info?sha=bad`)).status).toBe(400);

    const info = (await fetch(`${base}/issues/build-info?sha=${c2}&app=sidebar`).then((r) => r.json())) as {
      sha: string;
      subject?: string;
      onMain?: boolean;
      includedVerify: { id: string; title: string; fixSha: string }[];
      missingVerifyCount: number;
    };
    expect(info.sha).toBe(c2);
    expect(info.subject).toBe("c2");
    expect(info.onMain).toBe(true);
    expect(info.includedVerify.map((i) => i.id)).toEqual(["i-s1"]);
    expect(info.missingVerifyCount).toBe(1);
  }, 15_000);

  it("ignores canvas-web beacons from non-canonical side-port origins so worktrees never clobber main", async () => {
    const { gitDir, c1, c2Web, c4 } = makeGitRepo();
    const { base } = await startHubWithGit(gitDir);

    const postWithOrigin = (body: unknown, origin?: string) =>
      fetch(`${base}/issues/deployments`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(origin ? { origin } : {}) },
        body: JSON.stringify(body),
      });

    // Canonical Tailscale HTTPS origin updates canvas-web cleanly.
    const canonical = await postWithOrigin({ app: "canvas-web", runningSha: c4 }, "https://canvas-dev.tailnet.ts.net");
    expect(canonical.status).toBe(200);
    expect(await canonical.json()).toMatchObject({ ok: true, deployment: { app: "canvas-web", runningSha: c4 } });

    // Side-port worktree server (header or body origin) is ignored without overwriting c4.
    const sidePort = await postWithOrigin({ app: "canvas-web", runningSha: c1 }, "http://127.0.0.1:5213");
    expect(sidePort.status).toBe(200);
    expect(await sidePort.json()).toEqual({ ok: true, ignored: true, reason: "non-canonical-origin" });

    const bodySidePort = await postWithOrigin({
      app: "canvas-web",
      runningSha: c1,
      origin: "http://localhost:5176",
    });
    expect(bodySidePort.status).toBe(200);
    expect(await bodySidePort.json()).toEqual({ ok: true, ignored: true, reason: "non-canonical-origin" });

    // Canonical local port 5175 is accepted.
    const localCanonical = await postWithOrigin({ app: "canvas-web", runningSha: c2Web }, "http://127.0.0.1:5175");
    expect(localCanonical.status).toBe(200);
    expect(await localCanonical.json()).toMatchObject({
      ok: true,
      deployment: { app: "canvas-web", runningSha: c2Web },
    });

    const list = (await fetch(`${base}/issues/deployments`).then((r) => r.json())) as {
      deployments: { app: string; runningSha: string }[];
    };
    expect(list.deployments).toEqual([expect.objectContaining({ app: "canvas-web", runningSha: c2Web })]);
  }, 15_000);
});
