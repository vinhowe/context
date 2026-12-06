<script lang="ts">
  import { Icon } from "@context/ui";
  import Copy from "./Copy.svelte";
  import type { PendingShot } from "./pending-shots.ts";

  interface Props {
    shots: readonly PendingShot[];
    onRemove: (id: string) => void;
  }

  const { shots, onRemove }: Props = $props();
</script>

{#if shots.length > 0}
  <div class="flex flex-wrap gap-1">
    {#each shots as shot, idx (shot.id)}
      <button
        type="button"
        class="inline-flex h-5.5 cursor-pointer items-center gap-1 rounded-sm border border-border bg-muted/60 px-1.5 text-2xs text-foreground hover:border-destructive hover:text-destructive"
        aria-label="Remove shot {idx + 1}"
        onclick={() => onRemove(shot.id)}
      >
        <Copy id="dev.shot.chip_label" params={{ index: idx + 1, ext: shot.image.ext }} />
        <Icon name="x" size={11} strokeWidth={2.2} />
      </button>
    {/each}
  </div>
{/if}
