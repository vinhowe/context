<script lang="ts">
  import { CANVAS_Z } from "#lib/canvas-layers";
  import { oklchToCss } from "#lib/color";
  import type { VisibleSection } from "#lib/wasm/bridge";

  interface Props {
    sections: VisibleSection[];
    editingSectionId: string | null;
    onCommitTitle: (nodeId: string, title: string) => void;
    onCancelEdit: () => void;
  }

  const { sections, editingSectionId, onCommitTitle, onCancelEdit }: Props = $props();

  let draftTitle = $state("");

  $effect(() => {
    if (!editingSectionId) return;
    const match = sections.find((s) => s.node_id === editingSectionId);
    draftTitle = match?.title ?? "Section";
  });

  function focusAndSelect(el: HTMLInputElement, initialTitle: string): void {
    draftTitle = initialTitle;
    el.value = initialTitle;
    queueMicrotask(() => {
      el.focus();
      el.select();
    });
  }

  function handleKeyDown(e: KeyboardEvent, nodeId: string): void {
    if (e.key === "Enter") {
      e.preventDefault();
      onCommitTitle(nodeId, draftTitle);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onCancelEdit();
    }
  }
</script>

<div class="pointer-events-none fixed inset-0 overflow-hidden" style:z-index={CANVAS_Z.sections}>
  {#each sections as sec (sec.node_id)}
    {@const z = sec.zoom}
    {@const isNeutral = sec.fill.c < 0.01}
    {@const tintCss = oklchToCss({ l: sec.fill.l, c: sec.fill.c, h: sec.fill.h, a: 1 })}
    {@const badgeBg = isNeutral ? "var(--color-surface)" : `color-mix(in oklch, var(--color-surface) 82%, ${tintCss})`}
    {@const borderCol = isNeutral ? "var(--color-border)" : `color-mix(in oklch, var(--color-border) 45%, ${tintCss})`}
    <div
      data-section-id={sec.node_id}
      data-section-title={sec.title}
      class="absolute top-0 left-0 flex items-center"
      style:transform="translate3d({sec.header_x}px, {sec.header_y}px, 0)"
      style:min-width="{sec.header_width}px"
      style:height="{sec.header_height}px"
    >
      {#if editingSectionId === sec.node_id}
        <input
          data-section-title-input
          type="text"
          bind:value={draftTitle}
          use:focusAndSelect={sec.title}
          class="pointer-events-auto h-full min-w-[110px] rounded-[6px] border border-foreground bg-surface px-2 font-sans font-medium text-foreground shadow-sm outline-none"
          style:font-size="{Math.max(10, 12 * z)}px"
          onblur={() => onCommitTitle(sec.node_id, draftTitle)}
          onkeydown={(e) => handleKeyDown(e, sec.node_id)}
        />
      {:else}
        <div
          class="inline-flex h-full items-center rounded-[6px] border px-2 font-sans font-medium text-foreground shadow-xs"
          style:background-color={badgeBg}
          style:border-color={sec.is_selected ? "var(--color-foreground)" : borderCol}
          style:font-size="{Math.max(10, 12 * z)}px"
        >
          <span class="truncate">{sec.title}</span>
        </div>
      {/if}
    </div>
  {/each}
</div>
