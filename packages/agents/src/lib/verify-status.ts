// Client helpers for note-hub's `/issues/verify-status` git-ancestry endpoint.

export type VerifyBuildState = "live" | "staged" | "not_deployed" | "unknown";

export interface BuildInfo {
  readonly runningSha: string | null;
  readonly stagedSha: string | null;
  readonly subject?: string | undefined;
  readonly builtAt?: string | undefined;
}

export interface VerifyBuildStatus {
  readonly state: VerifyBuildState;
  readonly targetApp: string;
  readonly fixSha?: string | undefined;
  readonly runningSha?: string | undefined;
  readonly stagedSha?: string | null | undefined;
  readonly device?: string | undefined;
  readonly updatedAt?: string | undefined;
}

const VALID_STATES = new Set<string>(["live", "staged", "not_deployed", "unknown"]);

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const optStr = (v: unknown): string | undefined => (typeof v === "string" && v.length > 0 ? v : undefined);

function parseStatus(raw: unknown): VerifyBuildStatus | null {
  if (!isRecord(raw)) return null;
  const state = typeof raw.state === "string" && VALID_STATES.has(raw.state) ? (raw.state as VerifyBuildState) : null;
  const targetApp = optStr(raw.targetApp);
  if (!state || !targetApp) return null;
  const out: {
    state: VerifyBuildState;
    targetApp: string;
    fixSha?: string;
    runningSha?: string;
    stagedSha?: string | null;
    device?: string;
    updatedAt?: string;
  } = { state, targetApp };
  for (const key of ["fixSha", "runningSha", "device", "updatedAt"] as const) {
    const val = optStr(raw[key]);
    if (val) out[key] = val;
  }
  if (raw.stagedSha === null) out.stagedSha = null;
  else {
    const staged = optStr(raw.stagedSha);
    if (staged) out.stagedSha = staged;
  }
  return out;
}

export function verifyStatusLabel(state: VerifyBuildState): string {
  if (state === "live") return "Live in this build";
  if (state === "staged") return "Restart to test";
  if (state === "not_deployed") return "Not deployed yet";
  return "";
}

export function verifyStatusTitle(status: VerifyBuildStatus): string {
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
    const parsed = parseStatus(item);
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
