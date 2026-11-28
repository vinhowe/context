<script lang="ts">
  import Plus from "@lucide/svelte/icons/plus";

  import { nav } from "../keys/nav.svelte";
  import { Button } from "../lib/components/ui/button";
  import { Kbd } from "../lib/components/ui/kbd";
  import { ISSUE_APPS, type IssueAppId } from "../lib/issueApps";
  import { TAB_LABELS } from "../lib/issues-helpers";
  import { ISSUE_TABS, issuesStore, type IssueTab } from "../lib/issues.svelte";
  import { cn } from "../lib/utils";
  import { groupVerifyIssues, verifyTabTooltip } from "../lib/verify-groups";
  import AppIcon from "./AppIcon.svelte";
  import MainTopbar from "./MainTopbar.svelte";

  const {
    tab,
    appFilter = null,
    appCounts,
    tabTotal = 0,
    onSelectTab,
    onSelectApp,
    onNew,
  }: {
    tab: IssueTab;
    appFilter?: IssueAppId | null | undefined;
    appCounts: Record<IssueAppId, number>;
    tabTotal?: number | undefined;
    onSelectTab: (next: IssueTab) => void;
    onSelectApp: (next: IssueAppId | null) => void;
    onNew: () => void;
  } = $props();

  const verifyTooltip = $derived(verifyTabTooltip(groupVerifyIssues(issuesStore.verify, issuesStore.verifyStatuses)));
  const appFilterTooltip = "Filter by app ({ / } to switch)";
  const appFilterKeys = ["{", "}"] as const;
</script>

<MainTopbar
  class="justify-between"
  leadingPadding="pl-[calc(var(--issues-px)-0.5rem)]"
  trailingPadding="pr-(--issues-px)"
>
  <div data-no-drag class="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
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
              "text-[0.6875rem] tabular-nums",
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
      <Plus /> New <Kbd class="hidden @[32rem]:inline-flex">n</Kbd>
    </Button>
  </div>
</MainTopbar>

{#if tab !== "copy"}
  <div
    role="toolbar"
    aria-label="Filter by sub-service"
    title={appFilterTooltip}
    data-app-filter-bar="true"
    class="flex shrink-0 flex-wrap items-center gap-1 border-b bg-muted/20 py-1 pr-(--issues-px) pl-[calc(var(--issues-px)-0.5rem)]"
  >
    <button
      type="button"
      tabindex={-1}
      data-app-filter="all"
      aria-pressed={appFilter === null}
      onclick={() => {
        onSelectApp(null);
        nav.focus("issues");
      }}
      class={cn(
        "flex h-6 shrink-0 items-center gap-1.5 rounded-control px-2 text-xs transition",
        appFilter === null
          ? "bg-accent font-medium text-accent-foreground"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      <span>All</span>
      <span class="text-[0.6875rem] text-muted-foreground tabular-nums">{tabTotal}</span>
    </button>
    {#each ISSUE_APPS as spec (spec.id)}
      {@const count = appCounts[spec.id]}
      {@const active = appFilter === spec.id}
      <button
        type="button"
        tabindex={-1}
        data-app-filter={spec.id}
        aria-pressed={active}
        onclick={() => {
          onSelectApp(active ? null : spec.id);
          nav.focus("issues");
        }}
        class={cn(
          "flex h-6 shrink-0 items-center gap-1.5 rounded-control px-2 text-xs transition",
          active
            ? "bg-accent font-medium text-accent-foreground"
            : count > 0
              ? "text-muted-foreground hover:text-foreground"
              : "text-muted-foreground/55 hover:text-muted-foreground",
        )}
      >
        <AppIcon id={spec.id} class="size-3 shrink-0" />
        <span>{spec.label}</span>
        <span
          class={cn(
            "text-[0.6875rem] tabular-nums",
            active ? "text-accent-foreground/80" : count > 0 ? "text-muted-foreground" : "text-muted-foreground/50",
          )}
        >
          {count}
        </span>
      </button>
    {/each}
    <span
      class="ml-auto hidden items-center gap-1 text-[0.625rem] text-muted-foreground @[28rem]:inline-flex"
      title={appFilterTooltip}
    >
      {#each appFilterKeys as key (key)}<Kbd>{key}</Kbd>{/each}
    </span>
  </div>
{/if}
