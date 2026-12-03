<script lang="ts">
  import type { Issue } from "@context/issues/core";

  import { FloatingSurface, Icon, Kbd, cn } from "@context/ui";
  import { formatIssueRefTooltip, type PopupAnchorCoords } from "../lib/issueRefs";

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
  <FloatingSurface
    kind="menu"
    role="listbox"
    aria-label="Reference issue"
    data-issue-ref-picker="true"
    style={`left: ${String(position.left)}px; ${position.above ? `bottom: ${String(position.bottom ?? 0)}px;` : `top: ${String(position.top)}px;`}`}
    class={cn("absolute z-30 w-80 max-w-[calc(100vw-2rem)] text-xs", position.above ? "mb-1" : "mt-1")}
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
            idx === index ? "bg-pod-hover text-foreground" : "text-foreground hover:bg-pod-hover",
          )}
        >
          {#if issue.status === "in_progress"}
            <Icon name="circle-dashed" class="size-3.5 shrink-0 text-info" />
          {:else if issue.status === "verify"}
            <Icon name="eye" class="size-3.5 shrink-0 text-warning" />
          {:else if issue.status === "closed"}
            <Icon name="check-circle" class="size-3.5 shrink-0 text-success" />
          {:else if issue.status === "later"}
            <Icon name="clock" class="size-3.5 shrink-0 text-muted-foreground" />
          {:else if issue.status === "dismissed"}
            <Icon name="circle-x" class="size-3.5 shrink-0 text-muted-foreground" />
          {:else}
            <Icon name="circle-dot" class="size-3.5 shrink-0 text-foreground" />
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
    <div
      class="mt-1 flex items-center justify-between gap-2 border-t border-pod-border px-2 pt-1 text-[0.625rem] text-muted-foreground"
    >
      <span class="flex items-center gap-1"><Kbd>Tab</Kbd> pick</span>
      <span class="flex items-center gap-1"><Kbd>Esc</Kbd> dismiss</span>
    </div>
  </FloatingSurface>
{/if}
