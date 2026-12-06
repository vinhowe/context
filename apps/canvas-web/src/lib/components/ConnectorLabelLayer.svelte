<script lang="ts">
  import { copyText, getCopyStore } from "@context/dev-review";
  import { CANVAS_Z } from "#lib/canvas-layers";
  import InlineTitleInput from "#lib/components/InlineTitleInput.svelte";
  import type { VimSubMode } from "#lib/live-preview";
  import type { VisibleConnector } from "#lib/wasm/bridge";

  interface Props {
    connectors: VisibleConnector[];
    editingConnectorId: string | null;
    vimMode?: boolean;
    onVimSubModeChange?: ((mode: VimSubMode | null) => void) | undefined;
    onCommitLabel: (nodeId: string, label: string) => void;
    onCancelEdit: () => void;
  }

  const {
    connectors,
    editingConnectorId,
    vimMode = false,
    onVimSubModeChange,
    onCommitLabel,
    onCancelEdit,
  }: Props = $props();

  const copyStore = getCopyStore();
  const placeholderCopy = $derived(copyText(copyStore, "connector.label_placeholder"));
  const editingConnector = $derived(
    editingConnectorId ? (connectors.find((c) => c.node_id === editingConnectorId) ?? null) : null,
  );

  function handleCommit(value: string): void {
    const current = editingConnector;
    if (!current) return;
    onCommitLabel(current.node_id, value);
  }
</script>

{#if editingConnector}
  <div class="pointer-events-none absolute inset-0 overflow-hidden" style:z-index={CANVAS_Z.connectorLabels}>
    {#key editingConnector.node_id}
      {@const z = editingConnector.zoom}
      <div
        data-connector-id={editingConnector.node_id}
        data-connector-label={editingConnector.label ?? ""}
        class="absolute top-0 left-0 flex items-center"
        style:transform="translate3d({editingConnector.mid_x}px, {editingConnector.mid_y}px, 0) translate(-50%, -50%)"
      >
        <InlineTitleInput
          data-connector-label-input=""
          placeholder={placeholderCopy.text}
          initialValue={editingConnector.label ?? ""}
          {vimMode}
          {onVimSubModeChange}
          onCommit={handleCommit}
          onCancel={onCancelEdit}
          class="pointer-events-auto h-6 min-w-21 rounded-control border border-foreground bg-surface px-2 text-center font-sans font-medium text-foreground shadow-sm outline-none placeholder:text-muted-foreground"
          style="font-size: {Math.max(10, 12 * z)}px"
        />
      </div>
    {/key}
  </div>
{/if}
