import { copy, plain } from "./copy";

export type IssuesConnection = "idle" | "connecting" | "live" | "offline";

export interface ConnectionStatus {
  readonly healthy: boolean;
  /** Short problem label shown beside the dot when degraded; empty when healthy. */
  readonly label: string;
  /** Plain tooltip describing both connections (no middle dots). */
  readonly title: string;
}

function issuesProblemLabel(issuesConnection: Exclude<IssuesConnection, "live">): string {
  if (issuesConnection === "offline") return plain(copy("agents.sidebar.connection_issues_offline"));
  return plain(copy("agents.sidebar.connection_issues_connecting"));
}

/** Unify Hub WebSocket phase and Issues SSE stream state into one indicator status. */
export function computeConnectionStatus(phase: string, issuesConnection: IssuesConnection): ConnectionStatus {
  const title = plain(copy("agents.sidebar.connection", { hub: phase, issues: issuesConnection }));
  if (phase !== "connected") return { healthy: false, label: phase, title };
  if (issuesConnection !== "live") return { healthy: false, label: issuesProblemLabel(issuesConnection), title };
  return { healthy: true, label: "", title };
}
