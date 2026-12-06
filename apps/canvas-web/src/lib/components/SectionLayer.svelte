<script lang="ts">
  import { CANVAS_Z } from "#lib/canvas-layers";
  import InlineTitleInput from "#lib/components/InlineTitleInput.svelte";
  import type { VimSubMode } from "#lib/live-preview";
  import type { VisibleSection } from "#lib/wasm/bridge";

  interface Props {
    sections: VisibleSection[];
    editingSectionId: string | null;
    vimMode?: boolean;
    onVimSubModeChange?: ((mode: VimSubMode | null) => void) | undefined;
    onCommitTitle: (nodeId: string, title: string) => void;
    onCancelEdit: () => void;
  }

  const {
    sections,
    editingSectionId,
    vimMode = false,
    onVimSubModeChange,
    onCommitTitle,
    onCancelEdit,
  }: Props = $props();

  const editingSection = $derived(
    editingSectionId ? (sections.find((s) => s.node_id === editingSectionId) ?? null) : null,
  );

  function handleCommit(value: string): void {
    const current = editingSection;
    if (!current) return;
    onCommitTitle(current.node_id, value);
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
        <InlineTitleInput
          data-section-title-input=""
          initialValue={editingSection.title}
          {vimMode}
          {onVimSubModeChange}
          onCommit={handleCommit}
          onCancel={onCancelEdit}
          class="pointer-events-auto h-full min-w-28 rounded-control border border-foreground bg-surface px-2 font-sans font-medium text-foreground shadow-sm outline-none"
          style="font-size: {Math.max(10, 12 * z)}px"
        />
      </div>
    {/key}
  </div>
{/if}
