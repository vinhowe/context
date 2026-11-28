<script lang="ts">
  import Plus from "@lucide/svelte/icons/plus";

  import { nav } from "../keys/nav.svelte";
  import { Button } from "../lib/components/ui/button";
  import { Kbd } from "../lib/components/ui/kbd";
  import { TAB_LABELS } from "../lib/issues-helpers";
  import { ISSUE_TABS, issuesStore, type IssueTab } from "../lib/issues.svelte";
  import { cn } from "../lib/utils";
  import { groupVerifyIssues, verifyTabTooltip } from "../lib/verify-groups";

  const {
    tab,
    onSelectTab,
    onNew,
  }: {
    tab: IssueTab;
    onSelectTab: (next: IssueTab) => void;
    onNew: () => void;
  } = $props();

  const verifyTooltip = $derived(verifyTabTooltip(groupVerifyIssues(issuesStore.verify, issuesStore.verifyStatuses)));
</script>

<header class="drag-region flex h-(--topbar-height) shrink-0 items-center justify-between gap-2 border-b px-4">
  <div data-no-drag class="flex min-w-0 items-center gap-1 overflow-x-auto">
    {#each ISSUE_TABS as item (item)}
      {@const count = issuesStore.countForTab(item)}
      <button
        type="button"
        tabindex={-1}
        title={item === "verify" ? verifyTooltip : undefined}
        onclick={() => {
          onSelectTab(item);
          nav.focus("issues");
        }}
        class={cn(
          "flex h-6 shrink-0 items-center gap-1.5 rounded-control px-2 text-xs transition",
          tab === item ? "bg-accent font-medium text-accent-foreground" : "text-muted-foreground hover:text-foreground",
        )}
      >
        <span>{TAB_LABELS[item]}</span>
        {#if count > 0}
          <span
            class={cn(
              "font-mono text-[0.6875rem]",
              item === "verify" ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground",
            )}
          >
            {count}
          </span>
        {/if}
      </button>
    {/each}
  </div>
  <div data-no-drag class="flex shrink-0 items-center gap-2">
    <span
      class="flex items-center gap-1.5 text-[0.6875rem] text-muted-foreground"
      title={`Issues stream: ${issuesStore.connection}`}
    >
      <span
        class={cn(
          "size-1.5 rounded-full",
          issuesStore.connection === "live"
            ? "bg-emerald-500"
            : issuesStore.connection === "offline"
              ? "bg-amber-500"
              : "animate-pulse bg-muted-foreground",
        )}
      ></span>
      {#if issuesStore.connection !== "live"}{issuesStore.connection}{/if}
    </span>
    <Button variant="outline" size="sm" tabindex={-1} onclick={onNew}>
      <Plus /> New <Kbd>n</Kbd>
    </Button>
  </div>
</header>
