<script lang="ts">
  import { FloatingSurface } from "@context/ui";
  import { getCanvasContainerBounds } from "#lib/canvas-viewport-bounds";
  import ShortcutHint from "#lib/components/ShortcutHint.svelte";
  import type { CanvasContextMenuState } from "#lib/wasm/bridge";

  interface Props {
    menu: CanvasContextMenuState | null;
    onRun: (actionId: string) => void;
    onClose: () => void;
  }

  const { menu, onRun, onClose }: Props = $props();

  let backdropEl: HTMLDivElement | undefined = $state();
  const MENU_W = 216;

  function clampedPos(m: CanvasContextMenuState): { left: number; top: number } {
    const bounds = getCanvasContainerBounds(backdropEl);
    const hostW = backdropEl && backdropEl.clientWidth > 0 ? backdropEl.clientWidth : bounds.width;
    const hostH = backdropEl && backdropEl.clientHeight > 0 ? backdropEl.clientHeight : bounds.height;
    const maxW = Math.min(MENU_W, Math.max(120, hostW - 16));
    const maxH = Math.max(120, hostH - 16);
    const estH = Math.min(m.actions.length * 32 + 12, maxH);
    const maxL = Math.max(8, hostW - maxW - 8);
    const maxT = Math.max(8, hostH - estH - 8);
    return {
      left: Math.min(Math.max(8, m.x), maxL),
      top: Math.min(Math.max(8, m.y), maxT),
    };
  }

  function handleWindowKeyDown(e: KeyboardEvent): void {
    if (menu && e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  }
</script>

<svelte:window onkeydown={handleWindowKeyDown} />

{#if menu && menu.actions.length > 0}
  {@const pos = clampedPos(menu)}
  <!-- svelte-ignore a11y_no_static_element_interactions (backdrop dismisses menu on pointerdown or contextmenu; Escape handled on window) -->
  <div
    bind:this={backdropEl}
    class="absolute inset-0 z-30"
    onpointerdown={onClose}
    oncontextmenu={(e) => {
      e.preventDefault();
      onClose();
    }}
  >
    <FloatingSurface
      kind="menu"
      data-canvas-context-menu
      role="menu"
      tabindex={-1}
      class="absolute max-h-[calc(100%-16px)] w-54 max-w-[calc(100%-16px)] overflow-y-auto"
      style={`left: ${pos.left}px; top: ${pos.top}px;`}
      onpointerdown={(e: PointerEvent) => e.stopPropagation()}
    >
      {#each menu.actions as item (item.id)}
        <button
          type="button"
          role="menuitem"
          data-context-action={item.id}
          class="flex h-8 w-full items-center justify-between rounded-control px-2.5 text-left text-xs transition-colors {item.destructive
            ? 'text-destructive hover:bg-destructive/10'
            : 'text-foreground hover:bg-(--btn-ghost-hover)'}"
          onclick={() => {
            onClose();
            onRun(item.id);
          }}
        >
          <span class="ui-trim font-medium">{item.fallback_title}</span>
          {#if item.shortcut}
            <ShortcutHint shortcut={item.shortcut} />
          {/if}
        </button>
      {/each}
    </FloatingSurface>
  </div>
{/if}
