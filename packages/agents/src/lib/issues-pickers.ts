/**
 * Picker dialogs for `IssuesView`: choosing blockers for an issue and jumping to a tab or issue.
 */
import { nav } from "../keys/nav.svelte";
import { TAB_LABELS } from "./issues-helpers";
import { ISSUE_TABS, issuesStore, type Issue, type IssueTab } from "./issues.svelte";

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
      detail: c.status,
    })),
    onPick: (blockerId) => {
      void issuesStore.toggleBlocker(issue.id, blockerId).then((res) => {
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

export function openIssueFilterPicker(onTab: (tab: IssueTab) => void, onIssue: (id: string) => void): void {
  const tabItems = ISSUE_TABS.map((t) => ({
    value: `tab:${t}`,
    label: `Tab: ${TAB_LABELS[t]}`,
    detail: String(issuesStore.countForTab(t)),
  }));
  const issueItems = issuesStore.all.map((i) => ({
    value: `issue:${i.id}`,
    label: `${i.id} ${i.title}`,
    detail: i.status,
  }));
  nav.openPicker({
    title: "Jump to issue or tab",
    items: [...tabItems, ...issueItems],
    onPick: (value) => {
      if (value.startsWith("tab:")) onTab(value.slice(4) as IssueTab);
      else if (value.startsWith("issue:")) onIssue(value.slice(6));
    },
  });
}
