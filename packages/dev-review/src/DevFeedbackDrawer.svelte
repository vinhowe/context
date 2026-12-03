<script lang="ts">
  import { Icon } from "@context/ui";
  import DevQuickIssueForm from "./DevQuickIssueForm.svelte";
  import { devFeedback } from "./feedback.svelte";
  import { overlayShortcutLabel } from "./shortcuts.ts";
  const keyI = overlayShortcutLabel("I");
</script>

<div
  data-dev-overlay="true"
  class="fixed right-2 bottom-14 z-94 flex max-h-[calc(100dvh-4rem)] w-[min(380px,calc(100vw-16px))] flex-col overflow-y-auto rounded-popover border border-border bg-popover/95 p-3 font-sans text-popover-foreground shadow-xl backdrop-blur-md"
>
  <div class="mb-2 flex shrink-0 items-center justify-between gap-1.5 text-xs font-medium">
    <span>Issues ({devFeedback.openPins.length})</span>
    <div class="flex items-center gap-1.5">
      {#if devFeedback.canOpenTracker}
        <button
          type="button"
          class="h-6 cursor-pointer rounded-control border border-border bg-transparent px-2 text-2xs text-muted-foreground hover:bg-accent hover:text-accent-foreground"
          onclick={() => {
            devFeedback.drawerOpen = false;
            devFeedback.openTracker();
          }}
        >
          Tracker
        </button>
      {/if}
      <button
        type="button"
        aria-label="Close issues drawer"
        class="inline-flex size-6 cursor-pointer items-center justify-center rounded-control text-muted-foreground hover:bg-accent hover:text-accent-foreground"
        onclick={() => {
          devFeedback.drawerOpen = false;
        }}
      >
        <Icon name="x" size={14} strokeWidth={1.6} />
      </button>
    </div>
  </div>

  <DevQuickIssueForm />

  {#if devFeedback.openPins.length === 0}
    <p class="m-0 py-3 text-center text-xs text-muted-foreground">
      Toggle Inspect ({keyI}) to pin an element, or type above.
    </p>
  {:else}
    <ul class="m-0 flex max-h-64 min-h-0 flex-1 list-none flex-col gap-1.5 overflow-y-auto p-0">
      {#each devFeedback.openPins as pin (pin.id)}
        <li class="flex items-start justify-between gap-2 rounded-panel border border-border bg-muted/50 p-2 text-xs">
          <div class="min-w-0">
            <span class="rounded-sm bg-muted px-1.5 py-0.5 font-mono text-3xs uppercase text-warning">
              {pin.status === "later" ? "later" : pin.intent}
            </span>
            {#if devFeedback.canOpenTracker}
              <button
                type="button"
                class="ml-1.5 cursor-pointer bg-transparent p-0 font-mono text-3xs text-info hover:underline"
                onclick={() => {
                  devFeedback.drawerOpen = false;
                  devFeedback.openTracker(pin.id);
                }}
              >
                {pin.id}
              </button>
            {/if}
            {#if pin.svelteLoc ?? pin.selector}
              <span class="ml-1.5 font-mono text-3xs text-muted-foreground">{pin.svelteLoc ?? pin.selector}</span>
            {/if}
            {#if pin.attachmentCount}
              <span class="ml-1.5 font-mono text-3xs text-muted-foreground">[{pin.attachmentCount} attached]</span>
            {/if}
            <p class="mt-1 mb-0 text-foreground">{pin.note}</p>
          </div>
          <button
            type="button"
            aria-label="Dismiss issue"
            class="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-destructive"
            onclick={() => void devFeedback.deletePin(pin.id)}
          >
            <Icon name="x" size={13} strokeWidth={1.8} />
          </button>
        </li>
      {/each}
    </ul>
  {/if}
</div>
