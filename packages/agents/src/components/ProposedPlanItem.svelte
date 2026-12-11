<script lang="ts">
  import { Badge, Button, Icon, cn } from "@context/ui";
  import type { EnvironmentId, OrchestrationV2ProjectedTurnItem, ThreadId } from "@t3tools/contracts";

  import { nav } from "../keys/nav.svelte";
  import { copy } from "../lib/copy";
  import {
    canActOnProposedPlan,
    proposedPlanStatus,
    resolvePlanTitle,
    shouldCollapsePlan,
    type ProposedPlanActionContext,
    type ProposedPlanTurnItem,
  } from "../lib/proposedPlan.svelte";
  import Markdown from "./Markdown.svelte";
  import Text from "./Text.svelte";

  const {
    item,
    visibility = "local",
    environmentId,
    threadId,
    workspaceRoot = null,
    planAction,
  }: {
    item: ProposedPlanTurnItem;
    visibility?: OrchestrationV2ProjectedTurnItem["visibility"] | undefined;
    environmentId: EnvironmentId;
    threadId: ThreadId;
    workspaceRoot?: string | null | undefined;
    planAction?: ProposedPlanActionContext | undefined;
  } = $props();

  let expanded = $state(false);
  let copied = $state(false);

  const title = $derived(resolvePlanTitle(item.markdown));
  const status = $derived(proposedPlanStatus(item, planAction?.projection));
  const canCollapse = $derived(shouldCollapsePlan(item.markdown));
  const collapsed = $derived(canCollapse && !expanded);
  const canAct = $derived(
    planAction !== undefined && canActOnProposedPlan({ item, visibility, status, runId: planAction.runId }),
  );
  const isBusy = $derived(planAction?.busyPlanId === item.planId);
  const anyBusy = $derived(planAction?.busyPlanId !== null && planAction?.busyPlanId !== undefined);
  const errorText = $derived(planAction?.errorPlanId === item.planId ? planAction.errorMessage : null);

  function copyMarkdown() {
    navigator.clipboard.writeText(item.markdown).then(
      () => {
        copied = true;
        nav.message = copy("agents.plan.copied");
        setTimeout(() => {
          copied = false;
        }, 1500);
      },
      (cause: unknown) => {
        const error = cause instanceof Error ? cause.message : String(cause);
        nav.message = copy("agents.thread.copy_failed", { error });
      },
    );
  }
</script>

<div class="overflow-hidden rounded-panel border bg-card" data-proposed-plan={item.planId}>
  <div class="flex min-h-7 flex-wrap items-center justify-between gap-2 border-b px-2 py-1">
    <div class="flex min-w-0 items-center gap-2">
      <Icon name="list-checks" class="size-3.5 shrink-0 text-muted-foreground" />
      <span class="text-3xs font-medium tracking-wider text-muted-foreground uppercase">
        <Text text={copy("agents.item.plan")} />
      </span>
      {#if title}
        <span class="min-w-0 truncate text-xs font-medium text-foreground">{title}</span>
      {/if}
      {#if status === "completed"}
        <Badge variant="secondary"><Text text={copy("agents.plan.status_completed")} /></Badge>
      {:else if status === "superseded"}
        <Badge variant="outline"><Text text={copy("agents.plan.status_superseded")} /></Badge>
      {:else if item.streaming}
        <Badge variant="outline" class="animate-pulse motion-reduce:animate-none">
          <Text text={copy("agents.plan.status_drafting")} />
        </Badge>
      {/if}
    </div>
    <div class="flex shrink-0 items-center gap-1">
      <Button size="sm" variant="ghost" tabindex={-1} onclick={copyMarkdown}>
        <Icon name={copied ? "check" : "copy"} class="size-3" />
        <Text text={copy(copied ? "agents.plan.copied_short" : "agents.plan.copy")} />
      </Button>
      {#if canCollapse}
        <Button size="sm" variant="ghost" tabindex={-1} onclick={() => (expanded = !expanded)}>
          <Text text={copy(expanded ? "agents.plan.collapse" : "agents.plan.expand")} />
        </Button>
      {/if}
    </div>
  </div>

  <div class={cn("relative", collapsed && "max-h-64 overflow-hidden")}>
    <Markdown source={item.markdown} {environmentId} {threadId} {workspaceRoot} class="px-3 py-2" />
    {#if collapsed}
      <div
        class="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-linear-to-t from-card via-card/80 to-transparent"
      ></div>
    {/if}
  </div>

  {#if errorText}
    <div role="alert" class="border-t border-destructive/30 bg-destructive/5 px-3 py-1.5 text-2xs text-destructive">
      {errorText}
    </div>
  {/if}

  {#if planAction && (canAct || isBusy)}
    <div class="flex flex-wrap items-center justify-end gap-1.5 border-t bg-muted/30 px-3 py-2" data-plan-actions>
      <Button
        size="sm"
        variant="outline"
        tabindex={-1}
        disabled={anyBusy}
        data-action="plan-proceed"
        onclick={() => planAction.onExecute(item, "proceed")}
      >
        <Icon name="check" class="size-3" />
        <Text text={copy("agents.plan.proceed")} />
      </Button>
      <Button
        size="sm"
        variant="default"
        tabindex={-1}
        disabled={anyBusy}
        data-action="plan-implement"
        onclick={() => planAction.onExecute(item, "implement")}
      >
        {#if isBusy}
          <Icon name="loader" class="size-3 animate-spin motion-reduce:animate-none" />
          <Text text={copy("agents.plan.implementing")} />
        {:else}
          <Icon name="play" class="size-3" />
          <Text text={copy("agents.plan.implement")} />
        {/if}
      </Button>
    </div>
  {/if}
</div>
