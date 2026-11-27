// Pure non-reactive helpers for the Agents issues view (kept out of .svelte.ts to avoid Svelte reactivity lint rules).
import { attachmentName, parseIssueOp, type Issue, type IssueOp } from "@context/issues/core";

export type IssueTab = "verify" | "ready" | "active" | "later" | "copy" | "all";
export const ISSUE_TABS: readonly IssueTab[] = ["verify", "ready", "active", "later", "copy", "all"];

export type IssuePromptMode =
  | { readonly kind: "new"; readonly defaultLater: boolean }
  | { readonly kind: "edit"; readonly issueId: string; readonly title: string; readonly body: string }
  | { readonly kind: "reject"; readonly issueId: string; readonly title: string }
  | { readonly kind: "note"; readonly issueId: string; readonly title: string };

export const TAB_LABELS: Record<IssueTab, string> = {
  verify: "Verify",
  ready: "Ready",
  active: "Active",
  later: "Later",
  copy: "Copy",
  all: "All",
};

export function tabForStatus(status: Issue["status"]): IssueTab {
  if (status === "verify") return "verify";
  if (status === "in_progress") return "active";
  if (status === "later") return "later";
  return "all";
}

function randHex(bytes: number): string {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return [...arr].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const newIssueId = (): string => `i-${randHex(3)}`;
export const newOpId = (): string => `op-${Date.now().toString(36)}-${randHex(4)}`;
export const nowIso = (): string => new Date().toISOString();
export const normalizeHubBase = (url: string): string => url.trim().replace(/\/+$/, "");

export function parseStreamOps(raw: string): { ops: IssueOp[]; cursor: number } | null {
  try {
    const data = JSON.parse(raw) as { ops?: unknown[]; cursor?: number };
    const ops: IssueOp[] = [];
    if (Array.isArray(data.ops)) {
      for (const item of data.ops) {
        const parsed = parseIssueOp(item);
        if (parsed) ops.push(parsed);
      }
    }
    return { ops, cursor: typeof data.cursor === "number" ? data.cursor : 0 };
  } catch {
    return null;
  }
}

export function formatIssueDraft(issue: Issue): { readonly text: string; readonly entryTitle: string } {
  const lines = [`Work on issue ${issue.id}: ${issue.title}`];
  if (issue.body) lines.push("", issue.body);
  const ctx = issue.context;
  const metaPairs: readonly [string, string | undefined][] = [
    ["app", issue.app],
    ["location", ctx?.svelteLoc],
    ["selector", ctx?.selector],
    ["copy", ctx?.copyId],
    ["url", ctx?.url],
  ];
  const meta = metaPairs.filter((entry): entry is [string, string] => Boolean(entry[1])).map(([k, v]) => `${k}: ${v}`);
  if (meta.length > 0) lines.push("", ...meta);
  if (issue.attachments.length > 0) {
    lines.push(
      "",
      `Attachments: ${issue.attachments.map((a) => `.git/issues/assets/${attachmentName(a)}`).join(", ")}`,
    );
  }
  lines.push(
    "",
    `Run \`pnpm issue start ${issue.id}\` when starting and \`pnpm issue done ${issue.id}\` when ready to verify.`,
  );
  return { text: lines.join("\n"), entryTitle: `${issue.id} ${issue.title}` };
}
