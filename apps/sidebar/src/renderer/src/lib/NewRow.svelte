<script lang="ts">
  // A row being written in place (o / O: newrow.ts), drawn as a row: its bullet, and the editor
  // where its text will be, at its sibling's depth, and what # has said for it under that. j/k
  // past it keep it and go on (newrow.ts).
  import { untrack } from "svelte";
  import { titleOf } from "$shared/model";
  import type { CrossPostState } from "./crossposts";
  import { cancelEdit } from "./edit";
  import type { VimMode } from "./editor";
  import { besideNew, keepNew, leaveNew, shiftNew } from "./newrow";
  import { bulletMark } from "./rowmark";
  import { rowTint } from "./stance";
  import { store } from "./store.svelte";
  import { track } from "./track";
  import { ui, type NewRow } from "./ui.svelte";
  import Bullet from "./Bullet.svelte";
  import CrossPosts from "./CrossPosts.svelte";
  import Editor from "./Editor.svelte";
  import GutterRow from "./GutterRow.svelte";
  import RowChips from "./RowChips.svelte";

  const {
    row,
    focused,
    crossPost,
    parentIndented = false,
    onmode,
  }: {
    row: NewRow;
    focused: boolean;
    crossPost?: CrossPostState;
    /** True while indented as a child of a row that is itself visually indented under CrossPosts. */
    parentIndented?: boolean;
    onmode: (m: VimMode) => void;
  } = $props();
  /** Where it is, as it opened (once it's kept or left, the row being written is gone). */
  const placed: NewRow = untrack(() => $state.snapshot(row));
  /** Kept (j/k past it goes on from it, if something was written). */
  let kept = false;
  const choices = $derived(ui.editing?.kind === "new" ? ui.editing.choices : undefined);
  const stance = $derived(choices?.stance ?? null);
  const tint = $derived(rowTint(stance, true, focused));
  const crossPosts = $derived.by(() => {
    if (crossPost) return crossPost.header;
    track(store.rev);
    return (choices?.extra ?? []).map((id) => ({ id, title: titleOf(store.model.get(id)) }));
  });
  const baseDepth = $derived(placed.depth + (parentIndented ? 1 : 0));
  const crossPostIndented = $derived(crossPost ? crossPost.indented : crossPosts.length > 0);
  const rowDepth = $derived(baseDepth + (crossPostIndented ? 1 : 0));
  const rowClass = $derived(`flex items-baseline rounded-sm py-0.5 pr-1.5 pl-0.5 ${tint}`);
</script>

{#snippet rowBody()}
  <GutterRow depth={rowDepth}>
    {#snippet mark()}
      <Bullet folded={false} mark={bulletMark(true, focused)} />
    {/snippet}
    <Editor
      bind:this={ui.editor}
      doc={placed.text ?? ""}
      insert="end"
      onsave={(text: string) => (kept = keepNew(text, false))}
      onnext={(text: string) => keepNew(text, true)}
      oncancel={cancelEdit}
      hasneighbor={(dir: 1 | -1) => !!besideNew(placed, dir)}
      onboundary={(dir: 1 | -1) => leaveNew(kept, placed, dir)}
      onshift={(text: string, dir: 1 | -1) => shiftNew(placed, text, dir)}
      choosing
      {onmode}
    />
    {#if choices}<RowChips {choices} />{/if}
  </GutterRow>
{/snippet}

<!-- (data-entry: so the behavior record sees it selected, like any row.) -->
<div data-new-row data-entry="new" data-selected="true">
  {#if crossPosts.length}<CrossPosts threads={crossPosts} depth={baseDepth} selected />{/if}
  <div class={rowClass}>{@render rowBody()}</div>
</div>
