// Deployment tracking + cached git commit ancestry for verify-queue build status badges.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { resolveGitCommonDir, type Issue } from "@context/issues";

export interface DeploymentRecord {
  app: string;
  device?: string;
  runningSha: string;
  stagedSha?: string | null;
  updatedAt: string;
}

export type VerifyBuildState = "live" | "staged" | "not_deployed" | "unknown";

export interface VerifyBuildStatus {
  state: VerifyBuildState;
  targetApp: string;
  fixSha?: string;
  runningSha?: string;
  stagedSha?: string | null;
  device?: string;
  updatedAt?: string;
}

export interface ViewerBuildHint {
  app?: string;
  runningSha?: string;
  stagedSha?: string | null;
}

const HEX_SHA = /^[0-9a-f]{7,40}$/i;
const COMMIT_NOTE_RE = /\bcommit\s+([0-9a-f]{7,40})\b/i;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const nonEmptyStr = (v: unknown, max = 64): string | undefined =>
  typeof v === "string" && v.trim().length > 0 && v.trim().length <= max ? v.trim() : undefined;
const validSha = (v: unknown): string | undefined => {
  const s = nonEmptyStr(v, 40);
  return s && HEX_SHA.test(s) ? s.toLowerCase() : undefined;
};

/** Normalize app identifiers to deployment buckets (`sidebar`, `canvas-web`, `canvas-ipad`). */
export function normalizeDeploymentApp(app: string): string {
  const clean = app.trim().toLowerCase();
  if (clean === "canvas-ipad") return "canvas-ipad";
  if (clean === "canvas" || clean === "canvas-web") return "canvas-web";
  if (clean === "sidebar" || clean === "agents" || clean === "sidebar-writing") return "sidebar";
  return clean;
}

/** Infer which deployed app should be checked for an issue based on its app and tags. */
export function targetAppForIssue(issue: Pick<Issue, "app" | "tags">): string {
  if (issue.app) return normalizeDeploymentApp(issue.app);
  const tags = issue.tags.map((t) => t.toLowerCase());
  if (tags.includes("canvas-ipad")) return "canvas-ipad";
  if (tags.includes("canvas") || tags.includes("canvas-web")) return "canvas-web";
  return "sidebar";
}

function latestCommitIn(items: readonly { commit?: string }[]): string | null {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const sha = validSha(items[i]?.commit);
    if (sha) return sha;
  }
  return null;
}

function commitFromLatestNote(notes: readonly { text: string }[]): string | null {
  const lastText = notes.at(-1)?.text;
  const match = lastText ? COMMIT_NOTE_RE.exec(lastText) : null;
  return match?.[1] ? match[1].toLowerCase() : null;
}

/** Extract the latest fix commit SHA recorded on an issue (verifiedCommit -> verifications -> notes). */
export function fixCommitForIssue(issue: Pick<Issue, "verifiedCommit" | "verifications" | "notes">): string | null {
  return (
    validSha(issue.verifiedCommit) ??
    latestCommitIn(issue.verifications ?? []) ??
    latestCommitIn(issue.notes) ??
    commitFromLatestNote(issue.notes)
  );
}

export function parseDeploymentInput(raw: unknown): DeploymentRecord | null {
  if (!isRecord(raw)) return null;
  const rawApp = nonEmptyStr(raw.app, 64);
  const runningSha = validSha(raw.runningSha);
  if (!rawApp || !runningSha) return null;
  const app = normalizeDeploymentApp(rawApp);
  const device = nonEmptyStr(raw.device, 64);
  const stagedSha = raw.stagedSha === null ? null : validSha(raw.stagedSha);
  const updatedAt = nonEmptyStr(raw.updatedAt, 64) ?? new Date().toISOString();
  return {
    app,
    ...(device ? { device } : {}),
    runningSha,
    ...(stagedSha !== undefined ? { stagedSha } : {}),
    updatedAt,
  };
}

function resolveGitDir(storeDir: string, explicit?: string): string | null {
  if (explicit) return explicit;
  const parent = dirname(storeDir);
  if (existsSync(join(parent, "HEAD"))) return parent;
  return resolveGitCommonDir();
}

function runMergeBase(gitDir: string, ancestor: string, descendant: string): boolean | null {
  try {
    execFileSync("git", ["--git-dir", gitDir, "merge-base", "--is-ancestor", ancestor, descendant], {
      stdio: "ignore",
    });
    return true;
  } catch (err: unknown) {
    const status =
      typeof err === "object" && err !== null && "status" in err ? (err as { status?: unknown }).status : null;
    return status === 1 ? false : null;
  }
}

function deploymentKey(rec: Pick<DeploymentRecord, "app" | "device">): string {
  return rec.device ? `${rec.app}:${rec.device}` : rec.app;
}

function resolveStagedSha(raw: string | null | undefined, fallback: string | null | undefined): string | null {
  if (raw === null) return null;
  return validSha(raw) ?? fallback ?? null;
}

function mergeViewerBuild(
  targetApp: string,
  viewerRunning: string,
  viewer: ViewerBuildHint,
  stored: DeploymentRecord | null,
): DeploymentRecord {
  const merged: DeploymentRecord = {
    app: targetApp,
    runningSha: viewerRunning,
    stagedSha: resolveStagedSha(viewer.stagedSha, stored?.stagedSha),
    updatedAt: stored?.updatedAt ?? new Date().toISOString(),
  };
  if (stored?.device) merged.device = stored.device;
  return merged;
}

function buildStatusMeta(
  targetApp: string,
  fixSha: string | null,
  dep: DeploymentRecord | null,
): Omit<VerifyBuildStatus, "state"> {
  const out: Omit<VerifyBuildStatus, "state"> = { targetApp };
  if (fixSha) out.fixSha = fixSha;
  if (dep) {
    out.runningSha = dep.runningSha;
    out.stagedSha = dep.stagedSha ?? null;
    out.updatedAt = dep.updatedAt;
    if (dep.device) out.device = dep.device;
  }
  return out;
}

export class DeploymentTracker {
  private readonly filePath: string;
  private readonly gitDir: string | null;
  private readonly records = new Map<string, DeploymentRecord>();
  private readonly ancestryCache = new Map<string, boolean>();

  constructor(storeDir: string, gitDir?: string) {
    mkdirSync(storeDir, { recursive: true });
    this.filePath = join(storeDir, "deployments.json");
    this.gitDir = resolveGitDir(storeDir, gitDir);
    this.load();
  }

  private load(): void {
    if (!existsSync(this.filePath)) return;
    try {
      const raw: unknown = JSON.parse(readFileSync(this.filePath, "utf8"));
      if (!Array.isArray(raw)) return;
      for (const item of raw) {
        const rec = parseDeploymentInput(item);
        if (rec) this.records.set(deploymentKey(rec), rec);
      }
    } catch {
      // Ignore corrupt cache; next client report rewrites it.
    }
  }

  private persist(): void {
    const tmp = `${this.filePath}.${String(process.pid)}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.list(), null, 2), "utf8");
    renameSync(tmp, this.filePath);
  }

  upsert(raw: unknown): DeploymentRecord | null {
    const rec = parseDeploymentInput(raw);
    if (!rec) return null;
    rec.updatedAt = new Date().toISOString();
    this.records.set(deploymentKey(rec), rec);
    this.persist();
    return rec;
  }

  list(): DeploymentRecord[] {
    return [...this.records.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  latestForApp(app: string): DeploymentRecord | null {
    const target = normalizeDeploymentApp(app);
    return this.list().find((r) => r.app === target) ?? null;
  }

  isAncestor(fixSha: string, deployedSha: string): boolean | null {
    const fix = fixSha.toLowerCase();
    const dep = deployedSha.toLowerCase();
    if (fix === dep) return true;
    const key = `${fix}:${dep}`;
    const cached = this.ancestryCache.get(key);
    if (cached !== undefined) return cached;
    if (!this.gitDir) return null;
    const res = runMergeBase(this.gitDir, fix, dep);
    if (res !== null) this.ancestryCache.set(key, res);
    return res;
  }

  private resolveTargetBuild(targetApp: string, viewer?: ViewerBuildHint): DeploymentRecord | null {
    const stored = this.latestForApp(targetApp);
    if (!viewer) return stored;
    const viewerApp = viewer.app ? normalizeDeploymentApp(viewer.app) : "sidebar";
    const viewerRunning = validSha(viewer.runningSha);
    if (!viewerRunning || viewerApp !== targetApp) return stored;
    return mergeViewerBuild(targetApp, viewerRunning, viewer, stored);
  }

  private classifyBuild(fixSha: string, dep: DeploymentRecord): VerifyBuildState {
    const inRunning = this.isAncestor(fixSha, dep.runningSha);
    if (inRunning === true) return "live";
    if (dep.stagedSha && this.isAncestor(fixSha, dep.stagedSha) === true) return "staged";
    return inRunning === false ? "not_deployed" : "unknown";
  }

  statusForIssue(issue: Issue, viewer?: ViewerBuildHint): VerifyBuildStatus {
    const targetApp = targetAppForIssue(issue);
    const fixSha = fixCommitForIssue(issue);
    const dep = this.resolveTargetBuild(targetApp, viewer);
    const meta = buildStatusMeta(targetApp, fixSha, dep);
    const state: VerifyBuildState = fixSha && dep ? this.classifyBuild(fixSha, dep) : "unknown";
    return { state, ...meta };
  }

  verifyStatuses(issues: ReadonlyMap<string, Issue>, viewer?: ViewerBuildHint): Record<string, VerifyBuildStatus> {
    const out: Record<string, VerifyBuildStatus> = {};
    for (const issue of issues.values()) {
      if (issue.status !== "verify") continue;
      out[issue.id] = this.statusForIssue(issue, viewer);
    }
    return out;
  }
}
