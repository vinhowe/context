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
  const editingConnector = $derived(
    editingConnectorId ? (connectors.find((c) => c.node_id === editingConnectorId) ?? null) : null,
  );

  let draftLabel = $state("");

  function focusAndSelect(el: HTMLInputElement, initialLabel: string): void {
    draftLabel = initialLabel;
    el.value = initialLabel;
    queueMicrotask(() => {
      el.focus();
      el.select();
    });
  }

  function handleBlur(e: FocusEvent & { currentTarget: EventTarget & HTMLInputElement }): void {
    const current = editingConnector;
    if (!current) return;
    const mountedId = e.currentTarget.parentElement?.getAttribute("data-connector-id");
    if (mountedId === current.node_id) {
      onCommitLabel(current.node_id, draftLabel);
    }
  }

  function handleKeyDown(e: KeyboardEvent): void {
    const current = editingConnector;
    if (!current) return;
    if (e.key === "Enter") {
      e.preventDefault();
      onCommitLabel(current.node_id, draftLabel);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onCancelEdit();
    }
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
        <input
          data-connector-label-input
          type="text"
          placeholder={placeholderCopy.text}
          bind:value={draftLabel}
          use:focusAndSelect={editingConnector.label ?? ""}
          class="pointer-events-auto h-6 min-w-[84px] rounded-[6px] border border-foreground bg-surface px-2 text-center font-sans font-medium text-foreground shadow-sm outline-none placeholder:text-muted-foreground"
          style:font-size="{Math.max(10, 12 * z)}px"
          onblur={handleBlur}
          onkeydown={handleKeyDown}
        />
      </div>
    {/key}
  </div>
{/if}
