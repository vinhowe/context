// Reactive state for embedded Agents mode inside Sidebar, bridging outliner entries and agent
// sessions (shared/agents.ts).
import { tick } from "svelte";
import { titleOf, type AgentSessionRef, type Id } from "$shared/model";
import * as act from "./actions";
import { copyPlain } from "./copy";
import { outline } from "./selection.svelte";
import { store } from "./store.svelte";
import { flash, focusRoot, ui } from "./ui.svelte";

interface AgentDraftTarget {
  readonly entryId: Id;
  readonly title: string;
  readonly text: string;
}

class AgentsState {
  open = $state(false);
  targetThread = $state<AgentSessionRef | null>(null);
  draftFor = $state<AgentDraftTarget | null>(null);
}

export const agentsState = new AgentsState();

function openAgents(): void {
  ui.overlay = null;
  agentsState.open = true;
}

export function closeAgents(): void {
  agentsState.open = false;
  agentsState.draftFor = null;
  agentsState.targetThread = null;
  void tick().then(() => focusRoot());
}

export function toggleAgents(): void {
  if (agentsState.open) closeAgents();
  else openAgents();
}

export function openAgentSession(environmentId: string, threadId: string): void {
  ui.overlay = null;
  agentsState.draftFor = null;
  agentsState.targetThread = { environmentId, threadId };
  agentsState.open = true;
}

/** Open the selected entry's linked agent session, or start a new one seeded with the entry. */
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
  ui.overlay = null;
  agentsState.targetThread = null;
  agentsState.draftFor = { entryId: entry.id, title: titleOf(entry), text: entry.text };
  agentsState.open = true;
}

/** Called when a new thread is created inside AgentsHost; persists the entry <-> session link. */
export function handleAgentThreadCreated(environmentId: string, threadId: string): void {
  const pending = agentsState.draftFor;
  agentsState.targetThread = { environmentId, threadId };
  if (!pending) return;
  agentsState.draftFor = null;
  void act.linkAgent(pending.entryId, { environmentId, threadId });
}
