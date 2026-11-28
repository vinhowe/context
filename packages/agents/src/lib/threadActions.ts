import { nav } from "../keys/nav.svelte";
import { copy } from "./copy";
import { route } from "./route.svelte";
import type { SidebarThreadEntry } from "./sidebarSections";
import { archiveThread, deleteThread, renameThread, unarchiveThread } from "./t3";
import { normalizeThreadTitle, type ThreadMenuActionId } from "./threadContextMenu";

const errorText = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));

/** Archives a thread, leaving it if currently open, and reports the result on the status line. */
export function performArchive(entry: SidebarThreadEntry, opened: string | null): void {
  const { title } = entry.thread;
  archiveThread(entry.environmentId, entry.thread.id).then(
    () => {
      if (opened === entry.key) route.openNew();
      nav.message = copy("agents.sidebar.archived", { title });
    },
    (cause: unknown) => {
      nav.message = copy("agents.sidebar.archive_failed", { error: errorText(cause) });
    },
  );
}

/** Restores an archived thread and reports the result on the status line. */
export function performUnarchive(entry: SidebarThreadEntry): void {
  const { title } = entry.thread;
  unarchiveThread(entry.environmentId, entry.thread.id).then(
    () => {
      nav.message = copy("agents.sidebar.unarchived", { title });
    },
    (cause: unknown) => {
      nav.message = copy("agents.sidebar.unarchive_failed", { error: errorText(cause) });
    },
  );
}

/** Renames a thread when the draft differs from the current title and is non-empty. */
export function performRename(entry: SidebarThreadEntry, draft: string): void {
  const nextTitle = normalizeThreadTitle(draft, entry.thread.title);
  if (nextTitle === null) return;
  renameThread(entry.environmentId, entry.thread.id, nextTitle).then(
    () => {
      nav.message = copy("agents.sidebar.renamed", { title: nextTitle });
    },
    (cause: unknown) => {
      nav.message = copy("agents.sidebar.rename_failed", { error: errorText(cause) });
    },
  );
}

/** Deletes a thread, leaving it if currently open, and reports the result on the status line. */
export function performDelete(entry: SidebarThreadEntry, opened: string | null): void {
  const { title } = entry.thread;
  deleteThread(entry.environmentId, entry.thread.id).then(
    () => {
      if (opened === entry.key) route.openNew();
      nav.message = copy("agents.sidebar.deleted", { title });
    },
    (cause: unknown) => {
      nav.message = copy("agents.sidebar.delete_failed", { error: errorText(cause) });
    },
  );
}

/** Copies thread metadata text to the clipboard and reports feedback on the status line. */
export function performCopyText(text: string, copiedCopyId: string): void {
  navigator.clipboard.writeText(text).then(
    () => {
      nav.message = copy(copiedCopyId);
    },
    (cause: unknown) => {
      nav.message = copy("agents.thread.copy_failed", { error: errorText(cause) });
    },
  );
}

/** Executes a chosen context-menu action on a sidebar thread entry. */
export function runThreadMenuAction(
  action: ThreadMenuActionId,
  entry: SidebarThreadEntry,
  opened: string | null,
  onStartRename: (key: string) => void,
): void {
  if (action === "rename") onStartRename(entry.key);
  else if (action === "archive") performArchive(entry, opened);
  else if (action === "unarchive") performUnarchive(entry);
  else if (action === "copyBranch" && entry.thread.branch) {
    performCopyText(entry.thread.branch, "agents.sidebar.copied_branch");
  } else if (action === "copyId") performCopyText(entry.thread.id, "agents.sidebar.copied_id");
  else if (action === "delete") performDelete(entry, opened);
}
