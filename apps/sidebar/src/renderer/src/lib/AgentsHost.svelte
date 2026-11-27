<script lang="ts">
  // Thin host mounting @context/agents inside Sidebar, sharing Sidebar's copyStore and linking
  // created agent sessions back to the outliner entry that seeded them.
  import { AgentsView, type AgentDraftSeed, type AgentThreadRef } from "@context/agents";
  import { agentsState, closeAgents, handleAgentThreadCreated } from "./agents.svelte";
  import { copyStore } from "./copy";

  const initialThread = $derived<AgentThreadRef | null>(
    agentsState.targetThread
      ? {
          environmentId: agentsState.targetThread.environmentId,
          threadId: agentsState.targetThread.threadId,
        }
      : null,
  );

  const initialDraft = $derived<AgentDraftSeed | null>(
    agentsState.draftFor
      ? {
          text: agentsState.draftFor.text,
          entryTitle: agentsState.draftFor.title,
        }
      : null,
  );
</script>

<div class="h-full min-h-0 w-full min-w-0">
  <AgentsView
    embedded={true}
    {copyStore}
    {initialThread}
    {initialDraft}
    onThreadCreated={handleAgentThreadCreated}
    onExit={closeAgents}
  />
</div>
