<script lang="ts">
  import { Icon } from "@context/ui";
  import { Copy } from "@context/dev-review";
  import { onDestroy } from "svelte";
  import { CANVAS_Z } from "#lib/canvas-layers";
  import { type ActiveCanvasToast, subscribeCanvasToast } from "#lib/canvas-toast-state";

  interface Props {
    bottomOffsetPx?: number;
  }

  const { bottomOffsetPx = 0 }: Props = $props();

  let active = $state<ActiveCanvasToast | null>(null);
  const unsubscribe = subscribeCanvasToast((next) => {
    active = next;
  });

  onDestroy(() => {
    unsubscribe();
  });

  const bottomStyle = $derived(
    bottomOffsetPx > 0
      ? `calc(max(1rem, env(safe-area-inset-bottom)) + ${Math.round(bottomOffsetPx) + 8}px)`
      : "max(1rem, env(safe-area-inset-bottom))",
  );
</script>

<div
  class="pointer-events-none absolute inset-x-0 flex justify-center px-4"
  style:bottom={bottomStyle}
  style:z-index={CANVAS_Z.toast}
  aria-live="polite"
  aria-atomic="true"
>
  {#if active}
    {#key active.id}
      <div
        role="status"
        data-canvas-toast={active.copy_id}
        data-canvas-toast-variant={active.variant ?? undefined}
        data-canvas-toast-tone={active.tone}
        class="ui-trim pointer-events-none inline-flex h-8 max-w-full items-center gap-1.5 rounded-panel border border-background/12 bg-foreground px-3 text-xs leading-none font-medium text-background shadow-md select-none"
      >
        {#if active.tone === "blocked"}
          {#if active.copy_id === "toast.view_only"}
            <Icon name="eye" class="size-3.5 shrink-0 opacity-85" aria-hidden="true" />
          {:else}
            <Icon name="lock" class="size-3.5 shrink-0 opacity-85" aria-hidden="true" />
          {/if}
        {:else}
          <Icon name="check" class="size-3.5 shrink-0 opacity-85" aria-hidden="true" />
        {/if}
        <span class="truncate">
          <Copy
            id={active.copy_id}
            {...active.variant ? { variant: active.variant } : {}}
            {...active.params ? { params: active.params } : {}}
          />
        </span>
      </div>
    {/key}
  {/if}
</div>
