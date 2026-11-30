// Bridge from the Sidebar outliner strip to the dedicated Agents window (main/agents-window.ts).
import { titleOf } from "$shared/model";
import { copyPlain } from "./copy";
import { outline } from "./selection.svelte";
import { store } from "./store.svelte";
import { flash, ui } from "./ui.svelte";
import { view } from "./view.svelte";

export function openAgents(): void {
  window.sidebar.openAgents({ kind: "focus" });
}

export function openOutliner(): void {
  if (ui.inAgents) return;
  const threadId = view.current?.id;
  window.sidebar.openAgents({ kind: "outliner", ...(threadId ? { threadId } : {}) });
}

export function openCanvas(boardId?: string): void {
  window.sidebar.openAgents({ kind: "canvas", ...(boardId ? { boardId } : {}) });
}

export function openIssues(issueId?: string): void {
  window.sidebar.openAgents({ kind: "issues", ...(issueId ? { issueId } : {}) });
}

export function openVerify(): void {
  window.sidebar.openAgents({ kind: "issues", tab: "verify" });
}

export function openAgentSession(environmentId: string, threadId: string): void {
  window.sidebar.openAgents({ kind: "thread", environmentId, threadId });
}

/** Open the selected entry's linked agent session, or seed a new thread in the Agents window. */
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
  window.sidebar.openAgents({
    kind: "draft",
    entryId: entry.id,
    title: titleOf(entry),
    text: entry.text,
  });
}
