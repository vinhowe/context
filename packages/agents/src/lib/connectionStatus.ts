import { copy, plain } from "./copy";

export type IssuesConnection = "idle" | "connecting" | "live" | "offline";
type ConnectionKind = "ok" | "connecting" | "offline";

export interface ConnectionStatus {
  readonly healthy: boolean;
  readonly kind: ConnectionKind;
  /** Short problem label shown in the corner overlay when degraded; empty when healthy. */
  readonly label: string;
  /** Plain accessible description of both connections (no middle dots). */
  readonly title: string;
}

const OFFLINE_PHASES = new Set(["disconnected", "error", "failed", "offline", "backoff", "blocked"]);

function hubProblemLabel(phase: string): string {
  if (phase === "backoff") return plain(copy("agents.sidebar.connection_reconnecting"));
  return phase;
}

function issuesProblemLabel(issuesConnection: Exclude<IssuesConnection, "live">): string {
  if (issuesConnection === "offline") return plain(copy("agents.sidebar.connection_issues_offline"));
  return plain(copy("agents.sidebar.connection_issues_connecting"));
}

/** Unify Hub WebSocket phase and Issues SSE stream state into one indicator status. */
export function computeConnectionStatus(phase: string, issuesConnection: IssuesConnection): ConnectionStatus {
  const title = plain(copy("agents.sidebar.connection", { hub: phase, issues: issuesConnection }));
  if (phase !== "connected") {
    const kind: ConnectionKind = OFFLINE_PHASES.has(phase) ? "offline" : "connecting";
    return { healthy: false, kind, label: hubProblemLabel(phase), title };
  }
  if (issuesConnection !== "live") {
    const kind: ConnectionKind = issuesConnection === "offline" ? "offline" : "connecting";
    return { healthy: false, kind, label: issuesProblemLabel(issuesConnection), title };
  }
  return { healthy: true, kind: "ok", label: "", title };
}
