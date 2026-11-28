// Shared catalog, recency ordering, and fuzzy ranking for Agents switchers (Cmd+K and Ctrl+Tab).
import type { Issue, IssueStatus } from "@context/issues/core";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";

import { fuzzyMatch } from "../keys/fuzzy";
import { isIssueBlocked, tabForIssue, type IssueTab } from "./issues-helpers";
import type { Machine } from "./machines";
import type { Route } from "./route.svelte";
import type { ShellView, ThreadShell } from "./t3";

export interface ThreadTarget {
  readonly kind: "thread";
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly projectTitle: string;
  readonly machineLabel: string | null;
  readonly status: string;
  readonly activityMs: number;
}

export interface IssueTarget {
  readonly kind: "issue";
  readonly key: string;
  readonly issueId: string;
  readonly title: string;
  readonly status: IssueStatus;
  readonly tab: IssueTab;
  readonly app: string | null;
  readonly blocked: boolean;
  readonly updatedAt: string;
}

export type SwitchTarget = ThreadTarget | IssueTarget;

export type QuickActionId = "newThread" | "goIssues" | "goVerify";

export interface QuickAction {
  readonly kind: "action";
  readonly key: string;
  readonly actionId: QuickActionId;
  readonly title: string;
  readonly shortcut: string;
  readonly keywords: string;
}

type QuickItem = SwitchTarget | QuickAction;
export type QuickSection = "recent" | "issues" | "threads" | "actions";

export interface RankedQuickItem {
  readonly item: QuickItem;
  readonly score: number;
  readonly positions: readonly number[];
  readonly section: QuickSection;
}

export interface QuickRankInput {
  readonly targets: readonly SwitchTarget[];
  readonly actions: readonly QuickAction[];
  readonly mruKeys: readonly string[];
  readonly query: string;
}

export interface HighlightRun {
  readonly text: string;
  readonly hit: boolean;
}

const ISSUE_PRIORITY: Record<IssueStatus, number> = {
  verify: 0,
  in_progress: 1,
  open: 2,
  later: 3,
  closed: 4,
  dismissed: 5,
};

const MAX_RECENT = 6;
const MAX_BROWSE_ISSUES = 8;
const MAX_BROWSE_THREADS = 8;
const MAX_MRU_ITEMS = 24;

export const threadSwitchKey = (environmentId: string, threadId: string): string =>
  `thread:${environmentId}/${threadId}`;
export const issueSwitchKey = (issueId: string): string => `issue:${issueId}`;

export function routeSwitchKey(current: Route, localId: EnvironmentId | null): string | null {
  if (current.view === "thread") {
    const env = current.environmentId ?? localId;
    return env ? threadSwitchKey(env, current.threadId) : null;
  }
  if (current.view === "issues" && current.issueId) {
    return issueSwitchKey(current.issueId);
  }
  return null;
}

function threadActivity(thread: ThreadShell): number {
  const at = thread.latestRunRequestedAt ?? thread.latestRunStartedAt;
  return at ? at.epochMilliseconds : 0;
}

export function buildThreadTargets(
  machines: readonly Machine[],
  shells: ReadonlyMap<EnvironmentId, ShellView>,
): ThreadTarget[] {
  const multiMachine = machines.length > 1;
  const out: ThreadTarget[] = [];
  for (const machine of machines) {
    const shell = shells.get(machine.id);
    if (!shell) continue;
    const projects = new Map(shell.projects.filter((p) => !p.archivedAt).map((p) => [p.id, p]));
    for (const thread of shell.threads) {
      const project = projects.get(thread.projectId);
      if (!project) continue;
      out.push({
        kind: "thread",
        key: threadSwitchKey(machine.id, thread.id),
        environmentId: machine.id,
        threadId: thread.id,
        title: thread.title,
        projectTitle: project.title,
        machineLabel: multiMachine ? machine.label : null,
        status: thread.status,
        activityMs: threadActivity(thread),
      });
    }
  }
  return out.sort((a, b) => b.activityMs - a.activityMs || a.title.localeCompare(b.title));
}

function issueRankKey(item: IssueTarget): number {
  const base = ISSUE_PRIORITY[item.status] * 2;
  return item.status === "open" && item.blocked ? base + 1 : base;
}

export function buildIssueTargets(byId: ReadonlyMap<string, Issue>): IssueTarget[] {
  const out: IssueTarget[] = [];
  for (const issue of byId.values()) {
    const blocked = isIssueBlocked(issue, byId);
    out.push({
      kind: "issue",
      key: issueSwitchKey(issue.id),
      issueId: issue.id,
      title: issue.title,
      status: issue.status,
      tab: tabForIssue(issue, byId),
      app: issue.app ?? null,
      blocked,
      updatedAt: issue.updatedAt,
    });
  }
  return out.sort(
    (a, b) =>
      issueRankKey(a) - issueRankKey(b) || b.updatedAt.localeCompare(a.updatedAt) || a.issueId.localeCompare(b.issueId),
  );
}

export function issueStatusLabel(status: IssueStatus): string {
  return status === "in_progress" ? "active" : status;
}

export function issueStatusTone(status: IssueStatus): string {
  if (status === "verify") return "bg-amber-500/15 text-amber-600 dark:text-amber-400";
  if (status === "in_progress") return "bg-sky-500/15 text-sky-600 dark:text-sky-400";
  if (status === "closed") return "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400";
  return "bg-muted text-muted-foreground";
}

export function highlightRuns(text: string, positions: readonly number[]): HighlightRun[] {
  if (positions.length === 0) return [{ text, hit: false }];
  const marked = new Set(positions);
  const out: { text: string; hit: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    const hit = marked.has(i);
    const last = out.at(-1);
    if (last?.hit === hit) last.text += ch;
    else out.push({ text: ch, hit });
  }
  return out;
}

const isDoneIssue = (item: QuickItem): boolean =>
  item.kind === "issue" && (item.status === "closed" || item.status === "dismissed");

function collectRecent(
  targets: readonly SwitchTarget[],
  mruKeys: readonly string[],
  seen: Set<string>,
): RankedQuickItem[] {
  const byKey = new Map(targets.map((t) => [t.key, t]));
  const out: RankedQuickItem[] = [];
  for (const key of mruKeys) {
    if (out.length >= MAX_RECENT) break;
    const item = byKey.get(key);
    if (!item || seen.has(key)) continue;
    seen.add(key);
    out.push({ item, score: 0, positions: [], section: "recent" });
  }
  return out;
}

function collectSection(
  items: readonly SwitchTarget[],
  section: "issues" | "threads",
  seen: ReadonlySet<string>,
  limit: number,
): RankedQuickItem[] {
  const out: RankedQuickItem[] = [];
  for (const item of items) {
    if (out.length >= limit) break;
    if (!seen.has(item.key)) out.push({ item, score: 0, positions: [], section });
  }
  return out;
}

function browseQuickItems(input: QuickRankInput): RankedQuickItem[] {
  const seen = new Set<string>();
  const recent = collectRecent(input.targets, input.mruKeys, seen);
  const openIssues = input.targets.filter((t) => t.kind === "issue" && !isDoneIssue(t));
  const threads = input.targets.filter((t) => t.kind === "thread");
  return [
    ...recent,
    ...collectSection(openIssues, "issues", seen, MAX_BROWSE_ISSUES),
    ...collectSection(threads, "threads", seen, MAX_BROWSE_THREADS),
    ...input.actions.map((item): RankedQuickItem => ({ item, score: 0, positions: [], section: "actions" })),
  ];
}

function searchMetadata(item: QuickItem): string {
  if (item.kind === "issue") {
    return [
      item.issueId,
      item.title,
      item.status,
      issueStatusLabel(item.status),
      item.blocked ? "blocked" : "",
      item.app ?? "",
    ].join(" ");
  }
  if (item.kind === "thread") {
    return [item.title, item.projectTitle, item.machineLabel ?? "", item.status].join(" ");
  }
  return `${item.title} ${item.keywords}`;
}

function quickItemBonus(item: QuickItem, mruRank: ReadonlyMap<string, number>): number {
  const rank = mruRank.get(item.key);
  let bonus = rank === undefined ? 0 : Math.max(0.4, 2 - rank * 0.15);
  if (isDoneIssue(item)) bonus -= 4;
  if (item.kind === "action") bonus -= 1;
  return bonus;
}

const sectionFor = (item: QuickItem): QuickSection =>
  item.kind === "issue" ? "issues" : item.kind === "thread" ? "threads" : "actions";

function scoreQuickItem(item: QuickItem, query: string, mruRank: ReadonlyMap<string, number>): RankedQuickItem | null {
  const titleMatch = fuzzyMatch(item.title, query);
  const base = titleMatch ?? fuzzyMatch(searchMetadata(item), query);
  if (!base) return null;
  return {
    item,
    score: base.score + quickItemBonus(item, mruRank),
    positions: titleMatch ? titleMatch.positions : [],
    section: sectionFor(item),
  };
}

export function rankQuickItems(input: QuickRankInput): RankedQuickItem[] {
  const query = input.query.trim();
  if (!query) return browseQuickItems(input);

  const mruRank = new Map(input.mruKeys.map((key, idx) => [key, idx]));
  const scored: { entry: RankedQuickItem; order: number }[] = [];
  const all: QuickItem[] = [...input.targets, ...input.actions];

  all.forEach((item, order) => {
    const match = scoreQuickItem(item, query, mruRank);
    if (match) scored.push({ entry: match, order });
  });
  scored.sort((a, b) => b.entry.score - a.entry.score || a.order - b.order);
  return scored.map((s) => s.entry);
}

/** Default highlighted index: when browsing with no query, highlight the previous item behind current. */
export function initialQuickIndex(rows: readonly RankedQuickItem[], query: string, currentKey: string | null): number {
  if (rows.length === 0 || query.trim() !== "") return 0;
  const first = rows[0];
  if (first && currentKey !== null && first.item.key === currentKey && rows.length > 1) return 1;
  return 0;
}

function targetRecencyMs(target: SwitchTarget): number {
  if (target.kind === "thread") return target.activityMs;
  const parsed = Date.parse(target.updatedAt);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/**
 * MRU-ordered list of issues and threads for Ctrl+Tab cycling: current item at index 0,
 * followed by visited MRU items, then backfilled with active threads and issues by recency.
 */
export function orderMruTargets(
  targets: readonly SwitchTarget[],
  mruKeys: readonly string[],
  currentKey: string | null,
): SwitchTarget[] {
  const byKey = new Map(targets.map((t) => [t.key, t]));
  const seen = new Set<string>();
  const out: SwitchTarget[] = [];
  const pushKey = (key: string | null) => {
    if (!key || seen.has(key)) return;
    const item = byKey.get(key);
    if (!item) return;
    seen.add(key);
    out.push(item);
  };

  pushKey(currentKey);
  for (const key of mruKeys) pushKey(key);

  const rest = targets
    .filter((t) => !seen.has(t.key) && !isDoneIssue(t))
    .toSorted((a, b) => targetRecencyMs(b) - targetRecencyMs(a) || a.key.localeCompare(b.key));
  for (const item of rest) {
    if (out.length >= MAX_MRU_ITEMS) break;
    out.push(item);
  }
  return out;
}
