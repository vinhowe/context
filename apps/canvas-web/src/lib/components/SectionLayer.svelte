<script lang="ts">
  import { CANVAS_Z } from "#lib/canvas-layers";
  import type { VisibleSection } from "#lib/wasm/bridge";

  interface Props {
    sections: VisibleSection[];
    editingSectionId: string | null;
    onCommitTitle: (nodeId: string, title: string) => void;
    onCancelEdit: () => void;
  }

  const { sections, editingSectionId, onCommitTitle, onCancelEdit }: Props = $props();

  const editingSection = $derived(
    editingSectionId ? (sections.find((s) => s.node_id === editingSectionId) ?? null) : null,
  );

  let draftTitle = $state("");

  function focusAndSelect(el: HTMLInputElement, initialTitle: string): void {
    draftTitle = initialTitle;
    el.value = initialTitle;
    queueMicrotask(() => {
      el.focus();
      el.select();
    });
  }

  function handleBlur(e: FocusEvent & { currentTarget: EventTarget & HTMLInputElement }): void {
    const current = editingSection;
    if (!current) return;
    const mountedId = e.currentTarget.parentElement?.getAttribute("data-section-id");
    if (mountedId === current.node_id) {
      onCommitTitle(current.node_id, draftTitle);
    }
  }

  function handleKeyDown(e: KeyboardEvent): void {
    const current = editingSection;
    if (!current) return;
    if (e.key === "Enter") {
      e.preventDefault();
      onCommitTitle(current.node_id, draftTitle);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onCancelEdit();
    }
  }
</script>

{#if editingSection}
  <div class="pointer-events-none absolute inset-0 overflow-hidden" style:z-index={CANVAS_Z.sections}>
    {#key editingSection.node_id}
      {@const z = editingSection.zoom}
      <div
        data-section-id={editingSection.node_id}
        data-section-title={editingSection.title}
        class="absolute top-0 left-0 flex items-center"
        style:transform="translate3d({editingSection.header_x}px, {editingSection.header_y}px, 0)"
        style:min-width="{editingSection.header_width}px"
        style:height="{editingSection.header_height}px"
      >
        <input
          data-section-title-input
          type="text"
          bind:value={draftTitle}
          use:focusAndSelect={editingSection.title}
          class="pointer-events-auto h-full min-w-[110px] rounded-[6px] border border-foreground bg-surface px-2 font-sans font-medium text-foreground shadow-sm outline-none"
          style:font-size="{Math.max(10, 12 * z)}px"
          onblur={handleBlur}
          onkeydown={handleKeyDown}
        />
      </div>
    {/key}
  </div>
{/if}
