<script lang="ts">
  import { Button, Icon, cn, watch, type IconName } from "@context/ui";
  import type { Snippet } from "svelte";

  import { nav } from "../keys/nav.svelte";
  import type { Text as Shown } from "../lib/copy";
  import {
    getRequestsContext,
    isRequestCursor,
    requestCursorRing,
    type RequestCardAction,
    type RequestNavEntry,
  } from "../lib/requestCards";
  import Text from "./Text.svelte";

  const {
    kind,
    requestId,
    icon,
    title,
    heading,
    description,
    descriptionClass = "text-2xs text-muted-foreground",
    error = null,
    bodyClass = "gap-2.5 py-2.5",
    actions = [],
    actionsAlign = "end",
    navKey,
    bodyNavEntries = [],
    footerNote,
    children,
  }: {
    kind?: string;
    requestId?: string;
    icon: IconName;
    title: Shown;
    heading?: string | Shown;
    description?: string | Shown | null;
    descriptionClass?: string;
    error?: string | null;
    bodyClass?: string;
    actions?: readonly RequestCardAction[];
    actionsAlign?: "start" | "end";
    navKey?: string;
    bodyNavEntries?: readonly RequestNavEntry[];
    footerNote?: Snippet;
    children?: Snippet;
  } = $props();

  const ctx = getRequestsContext();

  // End-aligned footers display [secondary, primary] left-to-right; keyboard nav lands on primary first.
  const navEntries = $derived<readonly RequestNavEntry[]>([
    ...bodyNavEntries,
    ...(actionsAlign === "end" ? [...actions].reverse() : actions).map((action) => ({
      id: action.id,
      activate: action.onClick,
    })),
  ]);

  watch(
    () => (navKey ? { key: navKey, entries: navEntries } : null),
    (next) => (next ? ctx.register(next.key, next.entries) : undefined),
  );
</script>

{#snippet actionButtons()}
  {#each actions as action (action.id)}
    <Button
      size="sm"
      variant={action.variant ?? "default"}
      class={requestCursorRing(action.id)}
      data-cursor={isRequestCursor(action.id)}
      tabindex={-1}
      disabled={action.disabled}
      onpointerdown={() => nav.point("requests", action.id)}
      onclick={action.onClick}
    >
      {#if action.icon}<Icon name={action.icon} class={action.iconClass} />{/if}
      <Text text={action.label} />
    </Button>
  {/each}
{/snippet}

<section
  class="overflow-hidden rounded-panel border border-warning/50 bg-warning/5"
  data-request-kind={kind}
  data-request-id={requestId}
>
  <div
    class="flex h-7 items-center gap-1.5 border-b border-warning/30 px-3 text-3xs font-medium tracking-wider text-warning uppercase"
  >
    <Icon name={icon} class="size-3.5" /><Text text={title} />
  </div>
  <div class={cn("flex flex-col px-3", bodyClass)}>
    {#if heading !== undefined}
      <div class="flex flex-col gap-1">
        <p class="text-xs font-medium text-foreground">
          {#if typeof heading === "string"}{heading}{:else}<Text text={heading} />{/if}
        </p>
        {#if description}
          <p class={descriptionClass}>
            {#if typeof description === "string"}{description}{:else}<Text text={description} />{/if}
          </p>
        {/if}
      </div>
    {/if}

    {@render children?.()}

    {#if error}
      <p role="alert" class="text-2xs text-destructive">{error}</p>
    {/if}

    {#if actions.length > 0 || footerNote}
      {#if footerNote}
        <div class="flex flex-wrap items-center justify-between gap-2">
          {@render footerNote()}
          <div class="flex items-center gap-1.5">{@render actionButtons()}</div>
        </div>
      {:else}
        <div class={actionsAlign === "end" ? "flex items-center justify-end gap-1.5" : "flex flex-wrap gap-1.5"}>
          {@render actionButtons()}
        </div>
      {/if}
    {/if}
  </div>
</section>
