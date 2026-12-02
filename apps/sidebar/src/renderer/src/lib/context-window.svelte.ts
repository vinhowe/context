// Bridge from the Sidebar outliner strip to the primary Context window (main/context-window.ts).
import { titleOf } from "$shared/model";
import { copyPlain } from "./copy";
import { outline } from "./selection.svelte";
import { store } from "./store.svelte";
import { flash, ui } from "./ui.svelte";
import { view } from "./view.svelte";

export function openContext(): void {
  window.sidebar.openContext({ kind: "focus" });
}

export function openOutliner(): void {
  if (ui.inContextWindow) return;
  const threadId = view.current?.id;
  window.sidebar.openContext({ kind: "outliner", ...(threadId ? { threadId } : {}) });
}

export function openCanvas(boardId?: string): void {
  window.sidebar.openContext({ kind: "canvas", ...(boardId ? { boardId } : {}) });
}

export function openIssues(issueId?: string): void {
  window.sidebar.openContext({ kind: "issues", ...(issueId ? { issueId } : {}) });
}

export function openVerify(): void {
  window.sidebar.openContext({ kind: "issues", tab: "verify" });
}

export function openAgentSession(environmentId: string, threadId: string): void {
  window.sidebar.openContext({ kind: "thread", environmentId, threadId });
}

/** Open the selected entry's linked agent session, or seed a new thread in the primary Context window. */
export function openAgentForSelected(): void {
  const entry = outline.selected;
  if (!entry) {
    flash(copyPlain("sidebar.agent.no_entry"), "warn");
    return;
  }
  const linked = store.model.agents.get(entry.id);
  if (linked) {
    openAgentSession(linked.environmentId, linked.threadId);
    return;
  }
  window.sidebar.openContext({
    kind: "draft",
    entryId: entry.id,
    title: titleOf(entry),
    text: entry.text,
  });
}
