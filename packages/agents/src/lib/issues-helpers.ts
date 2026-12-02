// Pure non-reactive helpers for the Agents issues view (kept out of .svelte.ts to avoid Svelte reactivity lint rules).
import {
  ISSUE_ID_PREFIX,
  attachmentName,
  isUnblocking,
  parseIssueOp,
  type CreateIssueOp,
  type Issue,
  type IssueAttachment,
  type IssueOp,
  type IssueStatus,
} from "@context/issues/core";

import { issueAppOf, type IssueAppId } from "./issueApps";
import { extractAssetRefs } from "./issueAttachments";
import { extractIssueRefs } from "./issueRefs";

export type IssueTab = "verify" | "ready" | "active" | "blocked" | "later" | "copy" | "all";
export const ISSUE_TABS: readonly IssueTab[] = ["verify", "ready", "active", "blocked", "later", "copy", "all"];

export function stepIssueTab(tab: IssueTab, delta: number): IssueTab {
  const idx = ISSUE_TABS.indexOf(tab);
  return ISSUE_TABS[(idx + delta + ISSUE_TABS.length) % ISSUE_TABS.length] ?? tab;
}

export function editPromptModeFor(issue: Issue): IssuePromptMode {
  return { kind: "edit", issueId: issue.id, title: issue.title, body: issue.body ?? "", app: issueAppOf(issue) };
}

export function newPromptModeFor(
  tab: IssueTab,
  appFilter: IssueAppId | null,
  selected: Issue | null,
  defaultBlocked: boolean,
): IssuePromptMode {
  return {
    kind: "new",
    defaultLater: tab === "later",
    ...(appFilter ? { defaultApp: appFilter } : {}),
    ...(selected ? { blocker: { id: selected.id, title: selected.title }, defaultBlocked } : {}),
  };
}

export type IssuePromptMode =
  | {
      readonly kind: "new";
      readonly defaultLater: boolean;
      readonly defaultApp?: IssueAppId | null | undefined;
      readonly blocker?: { readonly id: string; readonly title: string } | undefined;
      readonly defaultBlocked?: boolean | undefined;
    }
  | {
      readonly kind: "edit";
      readonly issueId: string;
      readonly title: string;
      readonly body: string;
      readonly app?: IssueAppId | null | undefined;
    }
  | { readonly kind: "reject"; readonly issueId: string; readonly title: string }
  | { readonly kind: "note"; readonly issueId: string; readonly title: string };

export interface IssuePromptSubmitPayload {
  readonly title: string;
  readonly body: string;
  readonly app: IssueAppId | null;
  readonly later: boolean;
  readonly blockedBy?: string[];
  readonly image?: PromptImage;
  readonly attachments?: readonly IssueAttachment[];
  readonly keepOpen?: boolean;
}

export const TAB_LABELS: Record<IssueTab, string> = {
  verify: "Verify",
  ready: "Ready",
  active: "Active",
  blocked: "Blocked",
  later: "Later",
  copy: "Copy",
  all: "All",
};

const ISSUE_STATUS_LABELS: Record<IssueStatus, string> = {
  open: "Open",
  in_progress: "Active",
  verify: "Verify",
  later: "Later",
  closed: "Closed",
  dismissed: "Dismissed",
};

/** Canonical user-facing wording for an issue status across badges, rows, tooltips, and pickers. */
export function issueStatusLabel(status: IssueStatus): string {
  return ISSUE_STATUS_LABELS[status];
}

export function isIssueBlocked(
  issue: Pick<Issue, "blockedBy">,
  byId: ReadonlyMap<string, Pick<Issue, "status">>,
): boolean {
  return issue.blockedBy.some((id) => {
    const blocker = byId.get(id);
    return blocker !== undefined && !isUnblocking(blocker.status);
  });
}

export function blockedIssues(byId: ReadonlyMap<string, Issue>): Issue[] {
  const out: Issue[] = [];
  for (const issue of byId.values()) {
    if (issue.status === "open" && isIssueBlocked(issue, byId)) out.push(issue);
  }
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

export function tabForStatus(status: Issue["status"], blocked = false): IssueTab {
  if (status === "verify") return "verify";
  if (status === "in_progress") return "active";
  if (status === "later") return "later";
  if (status === "open") return blocked ? "blocked" : "ready";
  return "all";
}

export function tabForIssue(
  issue: Pick<Issue, "status" | "blockedBy">,
  byId: ReadonlyMap<string, Pick<Issue, "status">>,
): IssueTab {
  return tabForStatus(issue.status, isIssueBlocked(issue, byId));
}

function randHex(bytes: number): string {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return [...arr].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const newIssueId = (): string => `${ISSUE_ID_PREFIX}${randHex(3)}`;
export const newOpId = (): string => `op-${Date.now().toString(36)}-${randHex(4)}`;
export const nowIso = (): string => new Date().toISOString();
export const normalizeHubBase = (url: string): string => url.trim().replace(/\/+$/, "");

declare const __BUILD_COMMIT__: string | undefined;
declare const __BUILD_BRANCH__: string | undefined;
declare const __BUILD_DIRTY__: boolean | undefined;

export function defaultBuildCommit(): string | undefined {
  return typeof __BUILD_COMMIT__ === "string" && __BUILD_COMMIT__.length > 0 ? __BUILD_COMMIT__ : undefined;
}

export function defaultBuildBranch(): string | undefined {
  return typeof __BUILD_BRANCH__ === "string" && __BUILD_BRANCH__.length > 0 ? __BUILD_BRANCH__ : undefined;
}

export function defaultBuildDirty(): boolean {
  return typeof __BUILD_DIRTY__ === "boolean" && __BUILD_DIRTY__;
}

export interface CreateIssueInput {
  title: string;
  body?: string;
  status?: "open" | "later";
  app?: string;
  blockedBy?: string[];
  attachments?: IssueAttachment[];
}

function applyCreateOptionals(op: CreateIssueOp, input: CreateIssueInput, commit?: string): void {
  const body = input.body?.trim();
  if (body) op.body = body;
  if (input.app) op.app = input.app;
  if (commit) op.context = { commit };
  if (input.blockedBy?.length) op.blockedBy = input.blockedBy;
  if (input.attachments?.length) op.attachments = input.attachments;
}

export function buildCreateIssueOp(
  input: CreateIssueInput,
  meta: { actor: string; device: string; commit?: string | undefined },
): CreateIssueOp | null {
  const title = input.title.trim();
  if (!title) return null;
  const op: CreateIssueOp = {
    opId: newOpId(),
    at: nowIso(),
    actor: meta.actor,
    device: meta.device,
    issueId: newIssueId(),
    type: "create",
    title,
    status: input.status ?? "open",
  };
  applyCreateOptionals(op, input, meta.commit);
  return op;
}

export interface PromptImage {
  readonly bytes: Uint8Array;
  readonly ext: string;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function readImageFile(file: File): Promise<PromptImage> {
  const rawExt = file.type.startsWith("image/")
    ? file.type.slice("image/".length).toLowerCase().replace("jpeg", "jpg").replace("svg+xml", "svg")
    : "png";
  const ext = /^[a-z0-9]{1,8}$/.test(rawExt) ? rawExt : "png";
  return { bytes: new Uint8Array(await file.arrayBuffer()), ext };
}

export async function readClipboardImage(event: ClipboardEvent): Promise<PromptImage | null> {
  const items = event.clipboardData?.items;
  if (!items) return null;
  for (const item of items) {
    if (!item.type.startsWith("image/")) continue;
    const file = item.getAsFile();
    if (!file) continue;
    return readImageFile(file);
  }
  return null;
}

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

function extraReferencedAssets(issue: Issue): IssueAttachment[] {
  const owned = new Set(issue.attachments.map((a) => attachmentName(a).toLowerCase()));
  const sources = [issue.body, issue.reopenNote, ...issue.notes.map((n) => n.text)].filter(
    (s): s is string => typeof s === "string" && s.includes("asset:"),
  );
  const extra: IssueAttachment[] = [];
  for (const src of sources) {
    for (const ref of extractAssetRefs(src)) {
      const key = attachmentName(ref).toLowerCase();
      if (owned.has(key)) continue;
      owned.add(key);
      extra.push(ref);
    }
  }
  return extra;
}

function formatAssetLines(issue: Issue): string[] {
  const out: string[] = [];
  if (issue.attachments.length > 0) {
    out.push("", `Attachments: ${issue.attachments.map((a) => `.git/issues/assets/${attachmentName(a)}`).join(", ")}`);
  }
  const cited = extraReferencedAssets(issue);
  if (cited.length > 0) {
    out.push("", `Referenced assets: ${cited.map((a) => `.git/issues/assets/${attachmentName(a)}`).join(", ")}`);
  }
  return out;
}

function formatReferencedIssueLines(issue: Issue, byId?: ReadonlyMap<string, Pick<Issue, "id" | "title">>): string[] {
  const sources = [issue.title, issue.body, issue.reopenNote, ...issue.notes.map((n) => n.text)].filter(
    (s): s is string => typeof s === "string" && s.includes("#"),
  );
  const seen = new Set<string>([issue.id.toLowerCase()]);
  const refs: string[] = [];
  for (const src of sources) {
    for (const id of extractIssueRefs(src)) {
      if (seen.has(id)) continue;
      seen.add(id);
      const found = byId?.get(id);
      refs.push(found ? `${id} (${found.title})` : id);
    }
  }
  return refs.length > 0 ? ["", `Referenced issues: ${refs.join(", ")}`] : [];
}

export function formatIssueDraft(
  issue: Issue,
  byId?: ReadonlyMap<string, Pick<Issue, "id" | "title">>,
): { readonly text: string; readonly entryTitle: string } {
  const lines = [`Work on issue ${issue.id}: ${issue.title}`];
  if (issue.body) lines.push("", issue.body);
  const ctx = issue.context;
  const metaPairs: readonly [string, string | undefined][] = [
    ["app", issue.app],
    ["branch", ctx?.branch],
    ["commit", ctx?.commit],
    ["location", ctx?.svelteLoc],
    ["selector", ctx?.selector],
    ["copy", ctx?.copyId],
    ["url", ctx?.url],
  ];
  const meta = metaPairs.filter((entry): entry is [string, string] => Boolean(entry[1])).map(([k, v]) => `${k}: ${v}`);
  if (meta.length > 0) lines.push("", ...meta);
  lines.push(...formatAssetLines(issue));
  lines.push(...formatReferencedIssueLines(issue, byId));
  lines.push(
    "",
    `Run \`pnpm issue claim ${issue.id}\` when starting. When finished, commit cleanly (never push), attach evidence (e.g. for UI fixes, snap an after screenshot with \`pnpm shot agents --hash ... --out /tmp/after.png\`), run \`pnpm issue done ${issue.id} --note "..." --commit <sha> --attach /tmp/after.png --caption "after"\`, and for desktop fixes (\`sidebar\`/\`agents\`/\`dev-review\`) run \`bash scripts/redeploy-sidebar.sh\` (without \`--now\`) to stage the update.`,
  );
  return { text: lines.join("\n"), entryTitle: `${issue.id} ${issue.title}` };
}
