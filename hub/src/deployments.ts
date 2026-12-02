// Deployment tracking + cached git commit ancestry for verify-queue build status badges.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { resolveGitCommonDir, type Issue } from "@context/issues";
import { resolveDeploymentDevice, type TailscalePeer } from "./tailscale.ts";
import {
  deriveTargetApps,
  isCanonicalDeploymentOrigin,
  normalizeDeploymentApp,
  overallVerifyState,
  pickPrimaryTarget,
  readCommitApps,
  readCommitSubject,
  type VerifyBuildState,
} from "./verify-targets.ts";

export type { VerifyBuildState };

export interface DeploymentRecord {
  app: string;
  device?: string;
  runningSha: string;
  runningBranch?: string;
  stagedSha?: string | null;
  stagedBranch?: string | null;
  updatedAt: string;
}

interface BuildIncludedIssue {
  readonly id: string;
  readonly title: string;
  readonly app?: string;
  readonly fixSha: string;
}

export interface BuildInfoSummary {
  readonly sha: string;
  readonly subject?: string;
  readonly onMain?: boolean;
  readonly includedVerify: readonly BuildIncludedIssue[];
  readonly missingVerifyCount: number;
}

interface VerifyTargetStatus {
  readonly app: string;
  readonly state: VerifyBuildState;
  readonly runningSha?: string | undefined;
  readonly stagedSha?: string | null | undefined;
  readonly device?: string | undefined;
  readonly updatedAt?: string | undefined;
}

export interface VerifyBuildStatus {
  state: VerifyBuildState;
  targetApp: string;
  fixSha?: string | undefined;
  runningSha?: string | undefined;
  stagedSha?: string | null | undefined;
  device?: string | undefined;
  updatedAt?: string | undefined;
  readonly targets?: readonly VerifyTargetStatus[] | undefined;
}

export type DeploymentUpsertResult =
  | { readonly status: "updated"; readonly deployment: DeploymentRecord }
  | { readonly status: "ignored"; readonly reason: "non-canonical-origin" }
  | { readonly status: "invalid" };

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
function fixCommitForIssue(issue: Pick<Issue, "verifiedCommit" | "verifications" | "notes">): string | null {
  return (
    validSha(issue.verifiedCommit) ??
    latestCommitIn(issue.verifications ?? []) ??
    latestCommitIn(issue.notes) ??
    commitFromLatestNote(issue.notes)
  );
}

function collectIssueCommits(
  issue: Pick<Issue, "verifiedCommit" | "verifications" | "notes">,
  fixSha: string | null,
): string[] {
  const seen = new Set<string>();
  if (fixSha) seen.add(fixSha);
  for (const v of issue.verifications ?? []) {
    const sha = validSha(v.commit);
    if (sha) seen.add(sha);
  }
  return [...seen];
}

function parseNullableBranch(v: unknown): string | null | undefined {
  if (v === null) return null;
  return nonEmptyStr(v, 128);
}

function parseDeploymentInput(raw: unknown): DeploymentRecord | null {
  if (!isRecord(raw)) return null;
  const rawApp = nonEmptyStr(raw.app, 64);
  const runningSha = validSha(raw.runningSha);
  if (!rawApp || !runningSha) return null;
  const app = normalizeDeploymentApp(rawApp);
  const device = nonEmptyStr(raw.device, 64);
  const runningBranch = nonEmptyStr(raw.runningBranch, 128);
  const stagedSha = raw.stagedSha === null ? null : validSha(raw.stagedSha);
  const stagedBranch = parseNullableBranch(raw.stagedBranch);
  const updatedAt = nonEmptyStr(raw.updatedAt, 64) ?? new Date().toISOString();
  return {
    app,
    ...(device ? { device } : {}),
    runningSha,
    ...(runningBranch ? { runningBranch } : {}),
    ...(stagedSha !== undefined ? { stagedSha } : {}),
    ...(stagedBranch !== undefined ? { stagedBranch } : {}),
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

function buildTargetStatus(app: string, state: VerifyBuildState, dep: DeploymentRecord | null): VerifyTargetStatus {
  const out: {
    app: string;
    state: VerifyBuildState;
    runningSha?: string;
    stagedSha?: string | null;
    device?: string;
    updatedAt?: string;
  } = { app, state };
  if (dep) {
    out.runningSha = dep.runningSha;
    out.stagedSha = dep.stagedSha ?? null;
    out.updatedAt = dep.updatedAt;
    if (dep.device) out.device = dep.device;
  }
  return out;
}

function copyPrimaryMeta(out: VerifyBuildStatus, primary: VerifyTargetStatus | undefined): void {
  if (!primary) return;
  if (primary.runningSha) out.runningSha = primary.runningSha;
  if (primary.stagedSha !== undefined) out.stagedSha = primary.stagedSha;
  if (primary.device) out.device = primary.device;
  if (primary.updatedAt) out.updatedAt = primary.updatedAt;
}

function assembleVerifyStatus(
  state: VerifyBuildState,
  primary: VerifyTargetStatus | undefined,
  fixSha: string | null,
  targets: readonly VerifyTargetStatus[],
): VerifyBuildStatus {
  const out: VerifyBuildStatus = { state, targetApp: primary?.app ?? "sidebar", targets };
  if (fixSha) out.fixSha = fixSha;
  copyPrimaryMeta(out, primary);
  return out;
}

export class DeploymentTracker {
  private readonly filePath: string;
  private readonly gitDir: string | null;
  private readonly records = new Map<string, DeploymentRecord>();
  private readonly ancestryCache = new Map<string, boolean>();
  private readonly commitAppsCache = new Map<string, readonly string[]>();
  private readonly commitSubjectCache = new Map<string, string | null>();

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

  upsert(raw: unknown, peer?: TailscalePeer | null, origin?: string): DeploymentUpsertResult {
    const rec = parseDeploymentInput(raw);
    if (!rec) return { status: "invalid" };
    if (!isCanonicalDeploymentOrigin(rec.app, origin)) {
      return { status: "ignored", reason: "non-canonical-origin" };
    }
    const device = resolveDeploymentDevice(rec.device, peer);
    if (device) rec.device = device;
    rec.updatedAt = new Date().toISOString();
    this.records.set(deploymentKey(rec), rec);
    this.persist();
    return { status: "updated", deployment: rec };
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

  private commitAppsFor(sha: string): readonly string[] | null {
    const key = sha.toLowerCase();
    const cached = this.commitAppsCache.get(key);
    if (cached !== undefined) return cached;
    if (!this.gitDir) return null;
    const apps = readCommitApps(this.gitDir, key);
    if (apps !== null) this.commitAppsCache.set(key, apps);
    return apps;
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

  private classifyTarget(
    fixSha: string | null,
    fixResolvable: boolean,
    dep: DeploymentRecord | null,
  ): VerifyBuildState {
    if (!fixSha) return "unknown";
    if (dep) return this.classifyBuild(fixSha, dep);
    return fixResolvable ? "not_deployed" : "unknown";
  }

  private commitSubjectFor(sha: string): string | null {
    const key = sha.toLowerCase();
    if (this.commitSubjectCache.has(key)) return this.commitSubjectCache.get(key) ?? null;
    if (!this.gitDir) return null;
    const subject = readCommitSubject(this.gitDir, key);
    this.commitSubjectCache.set(key, subject);
    return subject;
  }

  private targetAppsForIssue(issue: Issue, fixSha: string | null): { targetApps: string[]; fixResolvable: boolean } {
    const fixCommitApps = fixSha ? this.commitAppsFor(fixSha) : null;
    const commitApps: string[] = [...(fixCommitApps ?? [])];
    for (const sha of collectIssueCommits(issue, fixSha)) {
      if (sha === fixSha) continue;
      const apps = this.commitAppsFor(sha);
      if (apps) commitApps.push(...apps);
    }
    return { targetApps: deriveTargetApps(issue, commitApps), fixResolvable: fixCommitApps !== null };
  }

  statusForIssue(issue: Issue, viewer?: ViewerBuildHint): VerifyBuildStatus {
    const fixSha = fixCommitForIssue(issue);
    const { targetApps, fixResolvable } = this.targetAppsForIssue(issue, fixSha);
    const targets = targetApps.map((app) => {
      const dep = this.resolveTargetBuild(app, viewer);
      return buildTargetStatus(app, this.classifyTarget(fixSha, fixResolvable, dep), dep);
    });
    const state = overallVerifyState(targets);
    const preferred = issue.app ? normalizeDeploymentApp(issue.app) : null;
    const primary = pickPrimaryTarget(targets, state, preferred);
    return assembleVerifyStatus(state, primary, fixSha, targets);
  }

  verifyStatuses(issues: ReadonlyMap<string, Issue>, viewer?: ViewerBuildHint): Record<string, VerifyBuildStatus> {
    const out: Record<string, VerifyBuildStatus> = {};
    for (const issue of issues.values()) {
      if (issue.status !== "verify") continue;
      out[issue.id] = this.statusForIssue(issue, viewer);
    }
    return out;
  }

  private classifyBuildVerifyIssue(
    issue: Issue,
    sha: string,
    filterApp: string | null,
  ): "missing" | BuildIncludedIssue | null {
    if (issue.status !== "verify") return null;
    const fixSha = fixCommitForIssue(issue);
    if (!fixSha) return null;
    const { targetApps } = this.targetAppsForIssue(issue, fixSha);
    if (filterApp && !targetApps.includes(filterApp)) return null;
    if (this.isAncestor(fixSha, sha) === true) {
      return { id: issue.id, title: issue.title, ...(issue.app ? { app: issue.app } : {}), fixSha };
    }
    return "missing";
  }

  buildInfo(rawSha: string, issues: ReadonlyMap<string, Issue>, app?: string): BuildInfoSummary | null {
    const sha = validSha(rawSha);
    if (!sha) return null;
    const filterApp = app ? normalizeDeploymentApp(app) : null;
    const includedVerify: BuildIncludedIssue[] = [];
    let missingVerifyCount = 0;

    for (const issue of issues.values()) {
      const outcome = this.classifyBuildVerifyIssue(issue, sha, filterApp);
      if (outcome === "missing") missingVerifyCount += 1;
      else if (outcome) includedVerify.push(outcome);
    }

    const subject = this.commitSubjectFor(sha);
    const onMain = this.gitDir ? runMergeBase(this.gitDir, sha, "refs/heads/main") : null;
    return {
      sha,
      ...(subject ? { subject } : {}),
      ...(onMain !== null ? { onMain } : {}),
      includedVerify,
      missingVerifyCount,
    };
  }
}
