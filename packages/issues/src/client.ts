// Canonical `/issues/*` hub HTTP wire types, runtime parsers, and fetch helpers (browser + Node Fetch-safe).
import { attachmentName, type IssueAttachment } from "./types.ts";
import { compact, isRecord, nonEmptyStr } from "./validate.ts";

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

/** Build the `/issues/assets/<sha>.<ext>` URL for a given hub base URL (empty base -> relative path). */
export function issueAssetUrl(baseUrl: string, asset: string | Pick<IssueAttachment, "sha" | "ext">): string {
  const name = typeof asset === "string" ? asset : attachmentName(asset);
  return `${baseUrl.replace(/\/+$/, "")}/issues/assets/${encodeURIComponent(name)}`;
}

function parseBuildIssue(raw: unknown): BuildIncludedIssue | null {
  if (!isRecord(raw)) return null;
  const id = nonEmptyStr(raw.id);
  const title = nonEmptyStr(raw.title);
  const fixSha = nonEmptyStr(raw.fixSha);
  if (!id || !title || !fixSha) return null;
  return { id, title, fixSha, ...compact({ app: nonEmptyStr(raw.app) }) };
}

/** Validate an untrusted JSON payload from `GET /issues/build-info`. */
export function parseBuildInfoSummary(raw: unknown): BuildInfoSummary | null {
  if (!isRecord(raw)) return null;
  const sha = nonEmptyStr(raw.sha);
  if (!sha || !Array.isArray(raw.includedVerify)) return null;
  const includedVerify = raw.includedVerify
    .map(parseBuildIssue)
    .filter((item): item is BuildIncludedIssue => item !== null);
  const missingVerifyCount =
    typeof raw.missingVerifyCount === "number" && Number.isFinite(raw.missingVerifyCount)
      ? Math.max(0, Math.round(raw.missingVerifyCount))
      : 0;
  return {
    sha,
    ...compact({
      subject: nonEmptyStr(raw.subject),
      onMain: typeof raw.onMain === "boolean" ? raw.onMain : undefined,
    }),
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
    const res = await fetch(`${baseUrl.replace(/\/+$/, "")}/issues/build-info?${params.toString()}`, {
      ...(opts?.signal ? { signal: opts.signal } : {}),
    });
    return res.ok ? parseBuildInfoSummary(await res.json()) : null;
  } catch {
    return null;
  }
}

const parseVerifyState = (raw: unknown): VerifyBuildState | null =>
  typeof raw === "string" && VALID_VERIFY_STATES.has(raw) ? (raw as VerifyBuildState) : null;

const parseBuildMeta = (raw: Record<string, unknown>) =>
  compact({
    runningSha: nonEmptyStr(raw.runningSha),
    stagedSha: raw.stagedSha === null ? null : nonEmptyStr(raw.stagedSha),
    device: nonEmptyStr(raw.device),
    updatedAt: nonEmptyStr(raw.updatedAt),
  });

function parseVerifyTarget(raw: unknown): VerifyTargetStatus | null {
  if (!isRecord(raw)) return null;
  const app = nonEmptyStr(raw.app);
  const state = parseVerifyState(raw.state);
  return app && state ? { app, state, ...parseBuildMeta(raw) } : null;
}

/** Validate an untrusted single-issue entry from `GET /issues/verify-status`. */
export function parseVerifyBuildStatus(raw: unknown): VerifyBuildStatus | null {
  if (!isRecord(raw)) return null;
  const state = parseVerifyState(raw.state);
  const targetApp = nonEmptyStr(raw.targetApp);
  if (!state || !targetApp) return null;
  const targets = Array.isArray(raw.targets)
    ? raw.targets.map(parseVerifyTarget).filter((item): item is VerifyTargetStatus => item !== null)
    : [];
  return {
    state,
    targetApp,
    ...compact({ fixSha: nonEmptyStr(raw.fixSha), targets: targets.length > 0 ? targets : undefined }),
    ...parseBuildMeta(raw),
  };
}
