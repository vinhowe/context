<script lang="ts">
  // A row being written in place (o / O: newrow.ts), drawn as a row: its bullet, and the editor
  // where its text will be, using the same visualDepth and cross-post grouping rules as saved rows.
  import { Copy } from "@context/dev-review";
  import { untrack } from "svelte";
  import { newRowPreview } from "./crossposts";
  import { cancelEdit } from "./edit";
  import type { VimMode } from "./editor";
  import { besideNew, keepNew, leaveNew, shiftNew } from "./newrow";
  import { thisPane } from "./panes.svelte";
  import { bulletMark } from "./rowmark";
  import { rowTint, STANCE_TONE } from "./stance";
  import { store } from "./store.svelte";
  import { track } from "./track";
  import { ui, type NewRow, type RowChoices } from "./ui.svelte";
  import Bullet from "./Bullet.svelte";
  import CrossPosts from "./CrossPosts.svelte";
  import Editor from "./Editor.svelte";
  import GutterRow from "./GutterRow.svelte";

  const { view, outline } = thisPane();

  const {
    row,
    focused,
    onmode,
  }: {
    row: NewRow;
    focused: boolean;
    onmode: (m: VimMode) => void;
  } = $props();
  /** Where it is, as it opened (once it's kept or left, the row being written is gone). */
  const placed: NewRow = untrack(() => $state.snapshot(row));
  /** Kept (j/k past it goes on from it, if something was written). */
  let kept = false;
  const choices = $derived(ui.editing?.kind === "new" ? ui.editing.choices : undefined);
  const stance = $derived(choices?.stance ?? null);
  const tint = $derived(rowTint(stance, true, focused));
  const preview = $derived.by(() => {
    track(store.rev);
    const context = placed.into && "thread" in placed.into ? placed.into.thread : null;
    return newRowPreview(
      outline.rows,
      store.model,
      {
        at: placed.at,
        above: placed.above,
        depth: placed.depth,
        ...(placed.parent ? { parent: placed.parent } : {}),
        context,
        extra: choices?.extra ?? [],
      },
      view.atGlance,
    );
  });
  const rowClass = $derived(`flex items-baseline rounded-control px-1.5 py-0.5 ${tint}`);
</script>

{#snippet rowChips(c: RowChoices)}
  {#if !!c.stance || c.pin !== null || c.today}
    <div class="mt-0.5 flex flex-wrap items-center gap-1 text-3xs text-muted-foreground">
      {#if c.stance}<span class="rounded-sm px-1 {STANCE_TONE[c.stance]}">
          <Copy id="sidebar.composer.stance_chip" params={{ stance: c.stance }} />
        </span>{/if}
      {#if c.pin !== null}<span class="rounded-sm bg-muted px-1">
          <Copy id="sidebar.composer.pin_chip" variant="here" params={{ term: c.pin }} />
        </span>{/if}
      {#if c.today}<span class="rounded-sm bg-muted px-1"><Copy id="sidebar.composer.on_today" /></span>{/if}
    </div>
  {/if}
{/snippet}

{#snippet rowBody()}
  <GutterRow depth={preview.rowDepth}>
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
    {#if choices}{@render rowChips(choices)}{/if}
  </GutterRow>
{/snippet}

<!-- (data-entry: so the behavior record sees it selected, like any row.) -->
<div data-new-row data-entry="new" data-selected="true">
  {#if preview.previewParents.length}<CrossPosts
      threads={preview.previewParents}
      depth={preview.baseDepth}
      selected
    />{/if}
  <div class={rowClass}>{@render rowBody()}</div>
</div>
