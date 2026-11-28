<script lang="ts">
  import { Kbd } from "../lib/components/ui/kbd";
  import type { IssueAppSpec } from "../lib/issueApps";
  import { cn } from "../lib/utils";
  import AppIcon from "./AppIcon.svelte";

  const {
    candidates,
    index,
    position,
    onHover,
    onSelect,
  }: {
    candidates: readonly IssueAppSpec[];
    index: number;
    position: { readonly left: number; readonly top: number };
    onHover: (next: number) => void;
    onSelect: (spec: IssueAppSpec) => void;
  } = $props();
</script>

{#if candidates.length > 0}
  <div
    role="listbox"
    aria-label="Mention sub-service"
    data-app-mention-picker="true"
    style:left={`${String(position.left)}px`}
    style:top={`${String(position.top)}px`}
    class="absolute z-30 mt-1 min-w-52 rounded-panel border bg-popover p-1 text-xs shadow-md"
  >
    {#each candidates as spec, idx (spec.id)}
      <button
        type="button"
        role="option"
        tabindex={-1}
        aria-selected={idx === index}
        data-app-mention-option={spec.id}
        onpointerenter={() => onHover(idx)}
        onpointerdown={(event) => {
          event.preventDefault();
          onSelect(spec);
        }}
        class={cn(
          "flex w-full items-center gap-2 rounded-control px-2 py-1 text-left transition-colors",
          idx === index ? "bg-accent text-accent-foreground" : "text-foreground hover:bg-accent/50",
        )}
      >
        <AppIcon id={spec.id} class="size-3.5 shrink-0 text-muted-foreground" />
        <span class="font-medium">{spec.label}</span>
        <span class="ml-auto text-[0.6875rem] text-muted-foreground">{spec.mention}</span>
      </button>
    {/each}
    <div class="mt-1 flex items-center justify-between gap-2 border-t px-2 pt-1 text-[0.625rem] text-muted-foreground">
      <span class="flex items-center gap-1"><Kbd>Tab</Kbd> pick</span>
      <span class="flex items-center gap-1"><Kbd>Esc</Kbd> dismiss</span>
    </div>
  </div>
{/if}
