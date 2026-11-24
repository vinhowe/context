<script lang="ts">
  // A row being written in place (o / O: newrow.ts), drawn as a row: its bullet, and the editor
  // where its text will be, at its sibling's depth, and what # has said for it under that. j/k
  // past it keep it and go on (newrow.ts).
  import { untrack } from "svelte";
  import { cancelEdit } from "./edit";
  import type { VimMode } from "./editor";
  import { INDENT } from "./indent";
  import { besideNew, keepNew, leaveNew, shiftNew } from "./newrow";
  import { ui, type NewRow } from "./ui.svelte";
  import Bullet from "./Bullet.svelte";
  import Editor from "./Editor.svelte";
  import RowChips from "./RowChips.svelte";

  const { row, onmode }: { row: NewRow; onmode: (m: VimMode) => void } = $props();
  /** Where it is, as it opened (once it's kept or left, the row being written is gone). */
  const placed: NewRow = untrack(() => $state.snapshot(row));
  /** Being kept (j/k past it goes on once it is). */
  let keeping: Promise<boolean> = Promise.resolve(false);
</script>

<div data-new-row class="flex items-baseline rounded-sm py-0.5 pr-1.5 pl-0.5">
  <div class="flex min-w-0 flex-1 gap-1" style:padding-left="{placed.depth * INDENT}px">
    <Bullet folded={false} mark="focused" />
    <div class="min-w-0 flex-1">
      <Editor
        bind:this={ui.editor}
        doc={placed.text ?? ""}
        insert="end"
        onsave={(text: string) => (keeping = keepNew(text, false))}
        onnext={(text: string) => void keepNew(text, true)}
        oncancel={cancelEdit}
        hasneighbor={(dir: 1 | -1) => !!besideNew(placed, dir)}
        onboundary={(dir: 1 | -1) => void leaveNew(keeping, placed, dir)}
        onshift={(text: string, dir: 1 | -1) => shiftNew(placed, text, dir)}
        choosing
        {onmode}
      />
      {#if ui.editing?.kind === "new" && ui.editing.choices}<RowChips choices={ui.editing.choices} />{/if}
    </div>
  </div>
</div>
