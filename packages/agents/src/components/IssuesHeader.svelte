<script lang="ts">
  import { nav } from "../keys/nav.svelte";
  import { Button, Icon, Kbd, Tooltip, cn } from "@context/ui";
  import { copy, plain } from "../lib/copy";
  import { ISSUE_APPS, type IssueAppId } from "../lib/issueApps";
  import { TAB_LABELS } from "../lib/issues-helpers";
  import { ISSUE_TABS, issuesStore, type IssueTab } from "../lib/issues.svelte";
  import { groupVerifyIssues, verifyTabTooltip } from "../lib/verify-groups";
  import AppIcon from "./AppIcon.svelte";
  import MainTopbar from "./MainTopbar.svelte";
  import Text from "./Text.svelte";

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
      <Tooltip
        label={item === "verify" ? verifyTooltip : undefined}
        disabled={item !== "verify" || !verifyTooltip}
        side="bottom"
      >
        <button
          type="button"
          tabindex={-1}
          onclick={() => {
            onSelectTab(item);
            nav.focus("issues");
          }}
          class={cn(
            "flex h-6 shrink-0 items-center gap-1.5 rounded-control px-2 text-xs transition",
            tab === item
              ? "bg-accent font-medium text-accent-foreground"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          <span>{TAB_LABELS[item]}</span>
          {#if count > 0}
            <span class={cn("text-2xs tabular-nums", item === "verify" ? "text-warning" : "text-muted-foreground")}>
              {count}
            </span>
          {/if}
        </button>
      </Tooltip>
    {/each}
  </div>
  <div data-no-drag class="flex shrink-0 items-center gap-2">
    <Button variant="outline" size="sm" tabindex={-1} onclick={onNew}>
      <Icon name="plus" />
      <Text text={copy("agents.issues.new_button")} />
      <Kbd class="hidden @[32rem]:inline-flex">n</Kbd>
    </Button>
  </div>
</MainTopbar>

{#if tab !== "copy"}
  <div
    role="toolbar"
    aria-label={plain(copy("agents.issues.filter_app_label"))}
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
      <Text text={copy("agents.issues.filter_all")} />
      <span class="text-2xs text-muted-foreground tabular-nums">{tabTotal}</span>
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
            "text-2xs tabular-nums",
            active ? "text-accent-foreground/80" : count > 0 ? "text-muted-foreground" : "text-muted-foreground/50",
          )}
        >
          {count}
        </span>
      </button>
    {/each}
    <Tooltip label={appFilterTooltip} side="bottom" align="end" class="ml-auto hidden @[28rem]:inline-flex">
      <span class="inline-flex items-center gap-1 text-3xs text-muted-foreground">
        {#each appFilterKeys as key (key)}<Kbd>{key}</Kbd>{/each}
      </span>
    </Tooltip>
  </div>
{/if}
