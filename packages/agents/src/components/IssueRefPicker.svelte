<script lang="ts">
  import CircleCheck from "@lucide/svelte/icons/circle-check";
  import CircleDashed from "@lucide/svelte/icons/circle-dashed";
  import CircleDot from "@lucide/svelte/icons/circle-dot";
  import CircleX from "@lucide/svelte/icons/circle-x";
  import Clock from "@lucide/svelte/icons/clock";
  import Eye from "@lucide/svelte/icons/eye";
  import type { Issue } from "@context/issues/core";

  import { Kbd } from "../lib/components/ui/kbd";
  import { formatIssueRefTooltip, type PopupAnchorCoords } from "../lib/issueRefs";
  import { cn } from "../lib/utils";

  const {
    candidates,
    index,
    position,
    onHover,
    onSelect,
  }: {
    candidates: readonly Issue[];
    index: number;
    position: PopupAnchorCoords;
    onHover: (next: number) => void;
    onSelect: (issue: Issue) => void;
  } = $props();

  let listEl: HTMLDivElement | undefined = $state();

  $effect(() => {
    const active = listEl?.querySelector<HTMLElement>("[aria-selected='true']");
    active?.scrollIntoView({ block: "nearest" });
  });
</script>

{#if candidates.length > 0}
  <div
    role="listbox"
    aria-label="Reference issue"
    data-issue-ref-picker="true"
    style:left={`${String(position.left)}px`}
    style:top={position.above ? undefined : `${String(position.top)}px`}
    style:bottom={position.above ? `${String(position.bottom ?? 0)}px` : undefined}
    class={cn(
      "absolute z-30 w-80 max-w-[calc(100vw-2rem)] rounded-panel border bg-popover p-1 text-xs shadow-md",
      position.above ? "mb-1" : "mt-1",
    )}
  >
    <div bind:this={listEl} class="max-h-56 overflow-y-auto">
      {#each candidates as issue, idx (issue.id)}
        <button
          type="button"
          role="option"
          tabindex={-1}
          aria-selected={idx === index}
          data-issue-ref-option={issue.id}
          title={formatIssueRefTooltip(issue.id, issue)}
          onpointerenter={() => onHover(idx)}
          onpointerdown={(event) => {
            event.preventDefault();
            onSelect(issue);
          }}
          class={cn(
            "flex w-full items-center gap-2 rounded-control px-2 py-1 text-left transition-colors",
            idx === index ? "bg-accent text-accent-foreground" : "text-foreground hover:bg-accent/50",
          )}
        >
          {#if issue.status === "in_progress"}
            <CircleDashed class="size-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
          {:else if issue.status === "verify"}
            <Eye class="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
          {:else if issue.status === "closed"}
            <CircleCheck class="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
          {:else if issue.status === "later"}
            <Clock class="size-3.5 shrink-0 text-muted-foreground" />
          {:else if issue.status === "dismissed"}
            <CircleX class="size-3.5 shrink-0 text-muted-foreground" />
          {:else}
            <CircleDot class="size-3.5 shrink-0 text-foreground" />
          {/if}
          <span class="min-w-0 flex-1 truncate font-medium">{issue.title}</span>
          {#if issue.app}
            <span class="shrink-0 rounded-sm bg-muted px-1 py-0.5 text-[0.625rem] text-muted-foreground">
              {issue.app}
            </span>
          {/if}
          <span class="shrink-0 text-[0.6875rem] text-muted-foreground">#{issue.id}</span>
        </button>
      {/each}
    </div>
    <div class="mt-1 flex items-center justify-between gap-2 border-t px-2 pt-1 text-[0.625rem] text-muted-foreground">
      <span class="flex items-center gap-1"><Kbd>Tab</Kbd> pick</span>
      <span class="flex items-center gap-1"><Kbd>Esc</Kbd> dismiss</span>
    </div>
  </div>
{/if}
