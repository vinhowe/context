<script lang="ts">
  import { Icon, Tooltip } from "@context/ui";
  // On a row, a clickable chip when the entry is linked to an agent session (shared/agents.ts).
  import { Copy } from "@context/dev-review";
  import { openAgentSession } from "./context-window.svelte";
  import { copyPlain } from "./copy";
  import { store } from "./store.svelte";
  import { track } from "./track";

  const { id }: { id: string } = $props();

  const session = $derived.by(() => {
    track(store.rev);
    return store.model.agents.get(id);
  });
</script>

{#if session}
  <Tooltip label={copyPlain("sidebar.agent.open_session")} side="top">
    <button
      type="button"
      class="flex items-center gap-0.5 rounded-sm bg-muted px-1 whitespace-nowrap text-muted-foreground hover:bg-muted/80 hover:text-foreground"
      tabindex={-1}
      onclick={(event) => {
        event.stopPropagation();
        openAgentSession(session.environmentId, session.threadId);
      }}
    >
      <Icon name="bot" class="size-2.5" /><Copy id="sidebar.agent.chip" />
    </button>
  </Tooltip>
{/if}
