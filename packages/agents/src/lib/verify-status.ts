// Client helpers for context-hub's `/issues/verify-status` git-ancestry endpoint.
import {
  parseVerifyBuildStatus,
  type VerifyBuildState,
  type VerifyBuildStatus,
  type VerifyTargetStatus,
} from "@context/issues/client";
import type { IssueOp } from "@context/issues/core";

export type { VerifyBuildState, VerifyBuildStatus, VerifyTargetStatus };

export interface BuildInfo {
  readonly runningSha: string | null;
  readonly stagedSha: string | null;
  readonly subject?: string | undefined;
  readonly builtAt?: string | undefined;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function verifyTargetAppLabel(app: string): string {
  if (app === "sidebar") return "Desktop";
  if (app === "canvas-web") return "Canvas";
  if (app === "canvas-ipad") return "iPad";
  return app;
}

export function verifyTargetStateLabel(state: VerifyBuildState): string {
  if (state === "live") return "Live";
  if (state === "staged") return "Restart to test";
  if (state === "not_deployed") return "Not deployed";
  return "Unchecked";
}

export function verifyStatusLabel(state: VerifyBuildState): string {
  if (state === "live") return "Live in this build";
  if (state === "staged") return "Restart to test";
  if (state === "not_deployed") return "Not deployed yet";
  return "";
}

export function verifyTargetTitle(target: VerifyTargetStatus, fixSha?: string): string {
  const parts = [`${verifyTargetAppLabel(target.app)}: ${verifyStatusLabel(target.state) || "Unchecked"}`];
  if (fixSha) parts.push(`fix ${fixSha.slice(0, 7)}`);
  if (target.runningSha) parts.push(`running ${target.runningSha.slice(0, 7)}`);
  if (target.stagedSha) parts.push(`staged ${target.stagedSha.slice(0, 7)}`);
  if (target.device) parts.push(`on ${target.device}`);
  return parts.join(", ");
}

export function verifyStatusTitle(status: VerifyBuildStatus): string {
  if (status.targets && status.targets.length > 1) {
    const parts = status.targets.map((t) => `${verifyTargetAppLabel(t.app)}: ${verifyTargetStateLabel(t.state)}`);
    if (status.fixSha) parts.push(`fix ${status.fixSha.slice(0, 7)}`);
    return parts.join(", ");
  }
  const parts = [verifyStatusLabel(status.state), `target ${status.targetApp}`];
  if (status.fixSha) parts.push(`fix ${status.fixSha.slice(0, 7)}`);
  if (status.runningSha) parts.push(`running ${status.runningSha.slice(0, 7)}`);
  if (status.stagedSha) parts.push(`staged ${status.stagedSha.slice(0, 7)}`);
  if (status.device) parts.push(`on ${status.device}`);
  return parts.filter(Boolean).join(", ");
}

export function verifyDotTone(state: VerifyBuildState): string {
  if (state === "live") return "bg-emerald-500";
  if (state === "staged") return "bg-amber-500";
  if (state === "not_deployed") return "bg-amber-500/45 ring-1 ring-amber-500/70";
  return "";
}

function buildVerifyStatusUrl(baseUrl: string, buildInfo: BuildInfo | null): string {
  const params = new URLSearchParams();
  if (buildInfo?.runningSha) params.set("runningSha", buildInfo.runningSha);
  if (buildInfo?.stagedSha) params.set("stagedSha", buildInfo.stagedSha);
  const qs = params.toString();
  return `${baseUrl}/issues/verify-status${qs ? `?${qs}` : ""}`;
}

function parseStatusesResponse(data: unknown): Record<string, VerifyBuildStatus> | null {
  if (!isRecord(data) || !isRecord(data.statuses)) return null;
  const out: Record<string, VerifyBuildStatus> = {};
  for (const [id, item] of Object.entries(data.statuses)) {
    const parsed = parseVerifyBuildStatus(item);
    if (parsed) out[id] = parsed;
  }
  return out;
}

export async function fetchVerifyStatuses(
  baseUrl: string,
  buildInfo: BuildInfo | null,
): Promise<Record<string, VerifyBuildStatus> | null> {
  try {
    const res = await fetch(buildVerifyStatusUrl(baseUrl, buildInfo));
    if (!res.ok) return null;
    return parseStatusesResponse(await res.json());
  } catch {
    return null;
  }
}

function isVerifyStatusStale(op: Extract<IssueOp, { type: "update" }>, cached: VerifyBuildStatus): boolean {
  if (op.app !== undefined) return true;
  if (op.status !== "verify" || !op.commit || !cached.fixSha) return false;
  return op.commit.toLowerCase() !== cached.fixSha.toLowerCase();
}

/** Drop cached verify statuses invalidated by an issue's app change or a new verified commit. */
export function pruneStaleVerifyStatuses(
  statuses: Readonly<Record<string, VerifyBuildStatus>>,
  ops: readonly IssueOp[],
): Record<string, VerifyBuildStatus> | null {
  let stale: Set<string> | null = null;
  for (const op of ops) {
    if (op.type !== "update") continue;
    const cached = statuses[op.issueId];
    if (!cached || !isVerifyStatusStale(op, cached)) continue;
    stale ??= new Set();
    stale.add(op.issueId);
  }
  if (!stale) return null;
  const next: Record<string, VerifyBuildStatus> = {};
  for (const [id, status] of Object.entries(statuses)) {
    if (!stale.has(id)) next[id] = status;
  }
  return next;
}
