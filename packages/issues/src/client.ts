// Canonical `/issues/*` hub HTTP wire types, runtime parsers, and fetch helpers (browser + Node Fetch-safe).
import { attachmentName, type IssueAttachment } from "./types.ts";

export type VerifyBuildState = "live" | "staged" | "not_deployed" | "unknown";

export interface DeploymentRecord {
  app: string;
  device?: string | undefined;
  runningSha: string;
  runningBranch?: string | undefined;
  stagedSha?: string | null | undefined;
  stagedBranch?: string | null | undefined;
  updatedAt: string;
}

export interface BuildIncludedIssue {
  readonly id: string;
  readonly title: string;
  readonly app?: string | undefined;
  readonly fixSha: string;
}

export interface BuildInfoSummary {
  readonly sha: string;
  readonly subject?: string | undefined;
  readonly onMain?: boolean | undefined;
  readonly includedVerify: readonly BuildIncludedIssue[];
  readonly missingVerifyCount: number;
}

export interface VerifyTargetStatus {
  readonly app: string;
  readonly state: VerifyBuildState;
  readonly runningSha?: string | undefined;
  readonly stagedSha?: string | null | undefined;
  readonly device?: string | undefined;
  readonly updatedAt?: string | undefined;
}

export interface VerifyBuildStatus {
  readonly state: VerifyBuildState;
  readonly targetApp: string;
  readonly fixSha?: string | undefined;
  readonly runningSha?: string | undefined;
  readonly stagedSha?: string | null | undefined;
  readonly device?: string | undefined;
  readonly updatedAt?: string | undefined;
  readonly targets?: readonly VerifyTargetStatus[] | undefined;
}

const VALID_VERIFY_STATES = new Set<string>(["live", "staged", "not_deployed", "unknown"]);

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const nonEmptyStr = (v: unknown): string | undefined => (typeof v === "string" && v.length > 0 ? v : undefined);

/** Build the `/issues/assets/<sha>.<ext>` URL for a given hub base URL (empty base -> relative path). */
export function issueAssetUrl(baseUrl: string, asset: string | Pick<IssueAttachment, "sha" | "ext">): string {
  const name = typeof asset === "string" ? asset : attachmentName(asset);
  const base = baseUrl.replace(/\/+$/, "");
  return `${base}/issues/assets/${encodeURIComponent(name)}`;
}

function parseBuildIssue(raw: unknown): BuildIncludedIssue | null {
  if (!isRecord(raw)) return null;
  const id = nonEmptyStr(raw.id);
  const title = nonEmptyStr(raw.title);
  const fixSha = nonEmptyStr(raw.fixSha);
  if (!id || !title || !fixSha) return null;
  const app = nonEmptyStr(raw.app);
  return { id, title, fixSha, ...(app ? { app } : {}) };
}

/** Validate an untrusted JSON payload from `GET /issues/build-info`. */
export function parseBuildInfoSummary(raw: unknown): BuildInfoSummary | null {
  if (!isRecord(raw)) return null;
  const sha = nonEmptyStr(raw.sha);
  if (!sha || !Array.isArray(raw.includedVerify)) return null;
  const subject = nonEmptyStr(raw.subject);
  const onMain = typeof raw.onMain === "boolean" ? raw.onMain : undefined;
  const includedVerify = raw.includedVerify
    .map(parseBuildIssue)
    .filter((item): item is BuildIncludedIssue => item !== null);
  const missingVerifyCount =
    typeof raw.missingVerifyCount === "number" && Number.isFinite(raw.missingVerifyCount)
      ? Math.max(0, Math.round(raw.missingVerifyCount))
      : 0;
  return {
    sha,
    ...(subject ? { subject } : {}),
    ...(onMain !== undefined ? { onMain } : {}),
    includedVerify,
    missingVerifyCount,
  };
}

/** Fetch and validate `GET <baseUrl>/issues/build-info?sha=...` (empty `baseUrl` uses same-origin). */
export async function fetchBuildInfo(
  baseUrl: string,
  sha: string,
  opts?: { readonly app?: string | undefined; readonly signal?: AbortSignal | undefined },
): Promise<BuildInfoSummary | null> {
  if (!sha) return null;
  try {
    const params = new URLSearchParams({ sha });
    if (opts?.app) params.set("app", opts.app);
    const base = baseUrl.replace(/\/+$/, "");
    const res = await fetch(`${base}/issues/build-info?${params.toString()}`, {
      ...(opts?.signal ? { signal: opts.signal } : {}),
    });
    if (!res.ok) return null;
    return parseBuildInfoSummary(await res.json());
  } catch {
    return null;
  }
}

interface MutableBuildMeta {
  runningSha?: string;
  stagedSha?: string | null;
  device?: string;
  updatedAt?: string;
}

function assignBuildMeta(raw: Record<string, unknown>, out: MutableBuildMeta): void {
  for (const key of ["runningSha", "device", "updatedAt"] as const) {
    const val = nonEmptyStr(raw[key]);
    if (val) out[key] = val;
  }
  if (raw.stagedSha === null) out.stagedSha = null;
  else {
    const staged = nonEmptyStr(raw.stagedSha);
    if (staged) out.stagedSha = staged;
  }
}

function parseVerifyState(raw: unknown): VerifyBuildState | null {
  return typeof raw === "string" && VALID_VERIFY_STATES.has(raw) ? (raw as VerifyBuildState) : null;
}

function parseVerifyTarget(raw: unknown): VerifyTargetStatus | null {
  if (!isRecord(raw)) return null;
  const app = nonEmptyStr(raw.app);
  const state = parseVerifyState(raw.state);
  if (!app || !state) return null;
  const out: MutableBuildMeta & { app: string; state: VerifyBuildState } = { app, state };
  assignBuildMeta(raw, out);
  return out;
}

function parseVerifyTargets(raw: unknown): readonly VerifyTargetStatus[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const list = raw.map(parseVerifyTarget).filter((item): item is VerifyTargetStatus => item !== null);
  return list.length > 0 ? list : undefined;
}

/** Validate an untrusted single-issue entry from `GET /issues/verify-status`. */
export function parseVerifyBuildStatus(raw: unknown): VerifyBuildStatus | null {
  if (!isRecord(raw)) return null;
  const state = parseVerifyState(raw.state);
  const targetApp = nonEmptyStr(raw.targetApp);
  if (!state || !targetApp) return null;
  const out: MutableBuildMeta & {
    state: VerifyBuildState;
    targetApp: string;
    fixSha?: string;
    targets?: readonly VerifyTargetStatus[];
  } = { state, targetApp };
  const fixSha = nonEmptyStr(raw.fixSha);
  if (fixSha) out.fixSha = fixSha;
  assignBuildMeta(raw, out);
  const targets = parseVerifyTargets(raw.targets);
  if (targets) out.targets = targets;
  return out;
}
