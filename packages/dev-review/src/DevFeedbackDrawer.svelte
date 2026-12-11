<script lang="ts">
  import { Icon } from "@context/ui";
  import Copy from "./Copy.svelte";
  import { copyText } from "./copy-ref.ts";
  import { getCopyStore } from "./copy-store.svelte";
  import DevQuickIssueForm from "./DevQuickIssueForm.svelte";
  import { devFeedback } from "./feedback.svelte";
  import { overlayShortcutLabel } from "./shortcuts.ts";
  import { issueIntent } from "./transport.ts";
  const keyI = overlayShortcutLabel("I");
  const copyStore = getCopyStore();
  const closeDrawerLabel = $derived(copyText(copyStore, "dev.drawer.close_label").text);
  const dismissIssueLabel = $derived(copyText(copyStore, "dev.drawer.dismiss_issue").text);
</script>

<div
  data-dev-overlay="true"
  class="fixed right-2 bottom-14 z-94 flex max-h-[calc(100dvh-4rem)] w-[min(380px,calc(100vw-16px))] flex-col overflow-y-auto rounded-popover border border-border bg-popover/95 p-3 font-sans text-popover-foreground shadow-xl backdrop-blur-md"
>
  <div class="mb-2 flex shrink-0 items-center justify-between gap-1.5 text-xs font-medium">
    <span><Copy id="dev.drawer.issues_count" params={{ count: devFeedback.openPins.length }} /></span>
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
          <Copy id="dev.build.tracker" />
        </button>
      {/if}
      <button
        type="button"
        aria-label={closeDrawerLabel}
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
      <Copy id="dev.drawer.empty_hint" params={{ shortcut: keyI }} />
    </p>
  {:else}
    <ul class="m-0 flex max-h-64 min-h-0 flex-1 list-none flex-col gap-1.5 overflow-y-auto p-0">
      {#each devFeedback.openPins as pin (pin.id)}
        {@const loc = pin.context?.svelteLoc ?? pin.context?.selector}
        <li class="flex items-start justify-between gap-2 rounded-panel border border-border bg-muted/50 p-2 text-xs">
          <div class="min-w-0">
            <span class="rounded-sm bg-muted px-1.5 py-0.5 font-mono text-3xs uppercase text-warning">
              {pin.status === "later" ? "later" : issueIntent(pin)}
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
            {#if loc}
              <span class="ml-1.5 font-mono text-3xs text-muted-foreground">{loc}</span>
            {/if}
            {#if pin.attachments.length}
              <span class="ml-1.5 font-mono text-3xs text-muted-foreground">
                <Copy id="dev.drawer.attached_count" params={{ count: pin.attachments.length }} />
              </span>
            {/if}
            <p class="mt-1 mb-0 text-foreground">{pin.title}</p>
          </div>
          <button
            type="button"
            aria-label={dismissIssueLabel}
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
