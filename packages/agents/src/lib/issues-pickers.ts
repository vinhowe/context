/**
 * Picker dialogs for `IssuesView`: choosing blockers for an issue and filtering by app, tab, or issue.
 */
import { nav } from "../keys/nav.svelte";
import { countIssuesByApp, ISSUE_APPS, normalizeIssueApp, type IssueAppId } from "./issueApps";
import { issueStatusLabel, TAB_LABELS } from "./issues-helpers";
import { ISSUE_TABS, issuesStore, type Issue, type IssueTab } from "./issues.svelte";
import { issueUndoStack } from "./issueUndo";

export function openIssueBlockersPicker(issue: Issue | null): void {
  if (!issue) return;
  const candidates = [...issuesStore.byId.values()].filter((c) => c.id !== issue.id && c.status !== "dismissed");
  if (candidates.length === 0) {
    nav.message = "No other issues to link";
    return;
  }
  nav.openPicker({
    title: `Blockers for ${issue.id}`,
    items: candidates.map((c) => ({
      value: c.id,
      label: `${issue.blockedBy.includes(c.id) ? "[x] " : ""}${c.id} ${c.title}`,
      detail: issueStatusLabel(c.status),
    })),
    onPick: (blockerId) => {
      void issuesStore.toggleBlocker(issue.id, blockerId).then((res) => {
        if (res === "added") {
          issueUndoStack.push({
            kind: "blocker",
            issueId: issue.id,
            blockerId,
            action: "remove",
            label: `blocking ${issue.id}`,
          });
        } else if (res === "removed") {
          issueUndoStack.push({
            kind: "blocker",
            issueId: issue.id,
            blockerId,
            action: "add",
            label: `unblocking ${issue.id}`,
          });
        }
        nav.message =
          res === "cycle"
            ? "Skipped: would create a cycle"
            : res === "added"
              ? `${issue.id} blocked by ${blockerId}`
              : `Unblocked ${issue.id} from ${blockerId}`;
      });
    },
  });
}

export interface IssueFilterPickerOptions {
  readonly onTab: (tab: IssueTab) => void;
  readonly onIssue: (id: string) => void;
  readonly onApp: (app: IssueAppId | null) => void;
  readonly currentApp: IssueAppId | null;
  readonly tabRows: readonly Issue[];
}

export function openIssueFilterPicker(opts: IssueFilterPickerOptions): void {
  const counts = countIssuesByApp(opts.tabRows);
  const appItems = [
    {
      value: "app:all",
      label: "App: All",
      detail: opts.currentApp === null ? `${String(opts.tabRows.length)} active` : String(opts.tabRows.length),
    },
    ...ISSUE_APPS.map((spec) => ({
      value: `app:${spec.id}`,
      label: `App: ${spec.label}`,
      detail: opts.currentApp === spec.id ? `${String(counts[spec.id])} active` : String(counts[spec.id]),
    })),
  ];
  const tabItems = ISSUE_TABS.map((t) => ({
    value: `tab:${t}`,
    label: `Tab: ${TAB_LABELS[t]}`,
    detail: String(issuesStore.countForTab(t)),
  }));
  const issueItems = issuesStore.all.map((i) => ({
    value: `issue:${i.id}`,
    label: `${i.id} ${i.title}`,
    detail: issueStatusLabel(i.status),
  }));
  nav.openPicker({
    title: "Filter by app, tab, or issue",
    items: [...appItems, ...tabItems, ...issueItems],
    onPick: (value) => {
      if (value === "app:all") opts.onApp(null);
      else if (value.startsWith("app:")) opts.onApp(normalizeIssueApp(value.slice(4)));
      else if (value.startsWith("tab:")) opts.onTab(value.slice(4) as IssueTab);
      else if (value.startsWith("issue:")) opts.onIssue(value.slice(6));
    },
  });
}
