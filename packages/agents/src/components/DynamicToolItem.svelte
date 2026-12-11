<script lang="ts">
  import { Badge, Icon, Tooltip, cn } from "@context/ui";
  import { SvelteSet } from "svelte/reactivity";

  import { copy } from "../lib/copy";
  import {
    dynamicToolBody,
    dynamicToolFailed,
    dynamicToolHasDetail,
    dynamicToolHtmlRender,
    dynamicToolIcon,
    dynamicToolLabel,
    dynamicToolSentMessage,
    type DynamicToolItem,
  } from "../lib/dynamicTool";
  import { assetUrlState, type EnvironmentId, type ThreadId, type TranscriptItem } from "../lib/t3";
  import HtmlRenderItem from "./HtmlRenderItem.svelte";
  import ImageLightbox from "./ImageLightbox.svelte";
  import Markdown from "./Markdown.svelte";
  import Text from "./Text.svelte";

  const {
    item,
    full,
    environmentId,
    threadId,
    workspaceRoot = null,
    expanded,
    onToggle,
  }: {
    item: DynamicToolItem;
    full: TranscriptItem["item"] | undefined;
    environmentId: EnvironmentId;
    threadId: ThreadId;
    workspaceRoot?: string | null | undefined;
    expanded: boolean;
    onToggle: (open: boolean) => void;
  } = $props();

  const label = $derived(dynamicToolLabel(item));
  const icon = $derived(dynamicToolIcon(item));
  const failed = $derived(dynamicToolFailed(item, full));
  const htmlRender = $derived(dynamicToolHtmlRender(item, full));
  const sentMessage = $derived(dynamicToolSentMessage(item, full));
  const canExpand = $derived(dynamicToolHasDetail(item) || item.status === "running");
  const body = $derived(expanded ? dynamicToolBody(item, full) : null);

  const failedImageIndices = new SvelteSet<number>();
  let lightboxIndex = $state<number | null>(null);

  const outputImages = $derived(
    (body?.images ?? []).map((resource) => ({
      resource,
      state: assetUrlState(environmentId, resource),
    })),
  );

  const lightboxItems = $derived<{ readonly src: string; readonly label: string }[]>(
    outputImages.flatMap(({ resource, state }) =>
      state._tag === "Success" && !failedImageIndices.has(resource.index)
        ? [{ src: state.url, label: `${label} #${resource.index + 1}` }]
        : [],
    ),
  );

  function openLightbox(url: string): void {
    const idx = lightboxItems.findIndex((entry) => entry.src === url);
    if (idx >= 0) lightboxIndex = idx;
  }

  const block = "group/work overflow-hidden rounded-panel border bg-card text-card-foreground";
  const summary =
    "flex h-7 cursor-default list-none items-center gap-2 px-2 text-xs select-none hover:bg-muted/50 [&::-webkit-details-marker]:hidden";
  const chevron = "size-3 shrink-0 text-muted-foreground transition-transform group-open/work:rotate-90";
  const pre = "max-h-80 overflow-auto border-t bg-muted/40 p-2.5 font-mono text-2xs/relaxed whitespace-pre-wrap";
  const empty = "border-t px-3 py-1.5 text-2xs text-muted-foreground";
</script>

{#if htmlRender !== null}
  <HtmlRenderItem {htmlRender} {environmentId} />
{:else if sentMessage !== null}
  <Markdown source={sentMessage} {environmentId} {threadId} {workspaceRoot} />
{:else if canExpand}
  <details
    class={cn(block, failed && "border-destructive/40")}
    open={expanded}
    ontoggle={(event) => onToggle(event.currentTarget.open)}
    data-tool-name={item.toolName ?? undefined}
  >
    <summary class={summary} tabindex="-1">
      <Icon name="chevron-right" class={chevron} />
      <Icon name={icon} class="size-3.5 shrink-0 text-muted-foreground" />
      <Tooltip {label} side="top" align="start" class="min-w-0 flex-1">
        <span class="block min-w-0 truncate">{label}</span>
      </Tooltip>
      {#if item.status === "running"}
        <Badge variant="outline" class="animate-pulse motion-reduce:animate-none">
          <Text text={copy("agents.item.running")} />
        </Badge>
      {:else if failed}
        <Badge variant="destructive">{item.status === "completed" ? "failed" : item.status}</Badge>
      {:else if item.status !== "completed"}
        <Badge variant="secondary">{item.status}</Badge>
      {/if}
    </summary>

    {#if body}
      {#if outputImages.length > 0}
        <div class="flex flex-wrap gap-2 border-t bg-muted/30 p-2.5">
          {#each outputImages as { resource, state } (resource.index)}
            {#if state._tag === "Success" && !failedImageIndices.has(resource.index)}
              <button
                type="button"
                tabindex={-1}
                class="overflow-hidden rounded-control border bg-card transition-opacity hover:opacity-90"
                onclick={() => openLightbox(state.url)}
              >
                <img
                  src={state.url}
                  alt={label}
                  loading="lazy"
                  decoding="async"
                  class="block max-h-64 max-w-full cursor-zoom-in object-contain"
                  onerror={() => failedImageIndices.add(resource.index)}
                />
              </button>
            {:else if state._tag === "Failure" || failedImageIndices.has(resource.index)}
              <span class="text-2xs text-muted-foreground"><Text text={copy("agents.item.image_unavailable")} /></span>
            {:else}
              <span class="animate-pulse text-2xs text-muted-foreground motion-reduce:animate-none">
                <Text text={copy("agents.item.image_loading")} />
              </span>
            {/if}
          {/each}
        </div>
      {/if}

      {#if body.args && body.args.length > 0}
        <dl
          class="flex max-h-80 flex-col gap-1 overflow-auto border-t bg-muted/30 px-2.5 py-2 font-mono text-2xs/relaxed"
        >
          {#each body.args as arg (arg.key)}
            <div class="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-2">
              <dt class="shrink-0 text-muted-foreground">{arg.key}</dt>
              <dd class="min-w-0 break-words whitespace-pre-wrap">{arg.text}</dd>
            </div>
          {/each}
        </dl>
      {:else if body.argsText}
        <pre class={pre}>{body.argsText}</pre>
      {/if}

      {#if body.loading}
        <div class={empty}><Text text={copy("agents.item.loading_output")} /></div>
      {:else if body.output}
        <pre class={pre}>{body.output}</pre>
      {:else if body.outputOmitted}
        <div class={empty}><Text text={copy("agents.item.omitted")} /></div>
      {:else if !body.args && !body.argsText && outputImages.length === 0}
        <div class={empty}><Text text={copy("agents.item.no_output")} /></div>
      {/if}
    {/if}
  </details>
{:else}
  <div
    class={cn("flex items-center gap-2 text-2xs text-muted-foreground", failed && "text-destructive")}
    data-tool-name={item.toolName ?? undefined}
  >
    <Icon name={icon} class="size-3.5 shrink-0" />
    <span class="min-w-0 truncate">{label}</span>
    {#if failed}
      <Badge variant="destructive">{item.status === "completed" ? "failed" : item.status}</Badge>
    {:else if item.status !== "completed"}
      <Badge variant="secondary">{item.status}</Badge>
    {/if}
  </div>
{/if}

{#if lightboxIndex !== null && lightboxItems.length > 0}
  <ImageLightbox
    items={lightboxItems}
    index={lightboxIndex}
    onSelect={(next: number) => {
      lightboxIndex = next;
    }}
    onClose={() => {
      lightboxIndex = null;
    }}
  />
{/if}
