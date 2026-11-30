<script lang="ts">
  import ShortcutHint from "#lib/components/ui/kbd/ShortcutHint.svelte";
  import type { CanvasContextMenuState } from "#lib/wasm/bridge";

  interface Props {
    menu: CanvasContextMenuState | null;
    onRun: (actionId: string) => void;
    onClose: () => void;
  }

  const { menu, onRun, onClose }: Props = $props();

  const MENU_W = 216;

  function clampedPos(m: CanvasContextMenuState): { left: number; top: number } {
    const maxW = Math.min(MENU_W, Math.max(120, window.innerWidth - 16));
    const maxH = Math.max(120, window.innerHeight - 16);
    const estH = Math.min(m.actions.length * 32 + 12, maxH);
    const maxL = Math.max(8, window.innerWidth - maxW - 8);
    const maxT = Math.max(8, window.innerHeight - estH - 8);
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
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="fixed inset-0 z-30"
    onpointerdown={onClose}
    oncontextmenu={(e) => {
      e.preventDefault();
      onClose();
    }}
  >
    <div
      data-canvas-context-menu
      role="menu"
      tabindex="-1"
      class="fixed max-h-[calc(100dvh-16px)] w-[216px] max-w-[calc(100vw-16px)] overflow-y-auto rounded-xl border border-border bg-surface/95 p-1 shadow-lg backdrop-blur-md"
      style:left="{pos.left}px"
      style:top="{pos.top}px"
      onpointerdown={(e) => e.stopPropagation()}
    >
      {#each menu.actions as item (item.id)}
        <button
          type="button"
          role="menuitem"
          data-context-action={item.id}
          class="flex h-8 w-full items-center justify-between rounded-lg px-2.5 text-left text-xs transition-colors {item.destructive
            ? 'text-red-500 hover:bg-red-500/10'
            : 'text-foreground hover:bg-muted'}"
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
    </div>
  </div>
{/if}
