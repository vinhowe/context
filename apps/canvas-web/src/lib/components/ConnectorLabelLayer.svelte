<script lang="ts">
  import { copyText, getCopyStore } from "@context/dev-review";
  import { CANVAS_Z } from "#lib/canvas-layers";
  import type { VisibleConnector } from "#lib/wasm/bridge";

  interface Props {
    connectors: VisibleConnector[];
    editingConnectorId: string | null;
    onCommitLabel: (nodeId: string, label: string) => void;
    onCancelEdit: () => void;
  }

  const { connectors, editingConnectorId, onCommitLabel, onCancelEdit }: Props = $props();

  const copyStore = getCopyStore();
  const placeholderCopy = $derived(copyText(copyStore, "connector.label_placeholder"));

  let draftLabel = $state("");

  $effect(() => {
    if (!editingConnectorId) return;
    const match = connectors.find((c) => c.node_id === editingConnectorId);
    draftLabel = match?.label ?? "";
  });

  function focusAndSelect(el: HTMLInputElement, initialLabel: string): void {
    draftLabel = initialLabel;
    el.value = initialLabel;
    queueMicrotask(() => {
      el.focus();
      el.select();
    });
  }

  function handleKeyDown(e: KeyboardEvent, nodeId: string): void {
    if (e.key === "Enter") {
      e.preventDefault();
      onCommitLabel(nodeId, draftLabel);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onCancelEdit();
    }
  }
</script>

<div class="pointer-events-none fixed inset-0 overflow-hidden" style:z-index={CANVAS_Z.connectorLabels}>
  {#each connectors as conn (conn.node_id)}
    {@const z = conn.zoom}
    {@const isEditing = editingConnectorId === conn.node_id}
    {#if isEditing || (conn.label !== null && conn.label.length > 0)}
      <div
        data-connector-id={conn.node_id}
        data-connector-label={conn.label ?? ""}
        class="absolute top-0 left-0 flex items-center"
        style:transform="translate3d({conn.mid_x}px, {conn.mid_y}px, 0) translate(-50%, -50%)"
      >
        {#if isEditing}
          <input
            data-connector-label-input
            type="text"
            placeholder={placeholderCopy.text}
            bind:value={draftLabel}
            use:focusAndSelect={conn.label ?? ""}
            class="pointer-events-auto h-6 min-w-[84px] rounded-[6px] border border-foreground bg-surface px-2 text-center font-sans font-medium text-foreground shadow-sm outline-none placeholder:text-muted-foreground"
            style:font-size="{Math.max(10, 12 * z)}px"
            onblur={() => onCommitLabel(conn.node_id, draftLabel)}
            onkeydown={(e) => handleKeyDown(e, conn.node_id)}
          />
        {:else if conn.label}
          <div
            class="inline-flex h-6 max-w-[200px] items-center rounded-[6px] border bg-surface/95 px-2 font-sans font-medium text-foreground shadow-xs"
            style:border-color={conn.is_selected ? "var(--color-foreground)" : "var(--color-border)"}
            style:font-size="{Math.max(10, 12 * z)}px"
          >
            <span class="truncate">{conn.label}</span>
          </div>
        {/if}
      </div>
    {/if}
  {/each}
</div>
