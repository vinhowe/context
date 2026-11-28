<script lang="ts">
  import DrIcon from "./DrIcon.svelte";
  import type { PendingShot } from "./pending-shots.ts";

  interface Props {
    shots: readonly PendingShot[];
    onRemove: (id: string) => void;
  }

  const { shots, onRemove }: Props = $props();
</script>

{#if shots.length > 0}
  <div class="dr-shot-chips">
    {#each shots as shot, idx (shot.id)}
      <button type="button" class="dr-shot-chip" aria-label="Remove shot {idx + 1}" onclick={() => onRemove(shot.id)}>
        <span>Shot {idx + 1} ({shot.image.ext})</span>
        <DrIcon name="x" size={11} strokeWidth={2.2} />
      </button>
    {/each}
  </div>
{/if}

<style>
  .dr-shot-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .dr-shot-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 22px;
    padding: 0 7px;
    border-radius: 5px;
    border: 1px solid #3f3f46;
    background: #18181b;
    color: #d4d4d8;
    font-family: inherit;
    font-size: 11px;
    cursor: pointer;
  }
  .dr-shot-chip:hover {
    border-color: #f87171;
    color: #fca5a5;
  }
</style>
