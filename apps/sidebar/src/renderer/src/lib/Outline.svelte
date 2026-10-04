<script lang="ts">
  // The log: an outline of the thread on screen (or of everything, at All threads), with time
  // spent in the thread among its entries, day and section headings, and the in-place editor.
  import { tick, untrack } from "svelte";
  import { compose } from "./compose.svelte";
  import { cancelEdit, handoff, hasNeighbor, saveEdit } from "./edit";
  import type { VimMode } from "./editor";
  import { openAndEmpty, sectionStart } from "./outline";
  import { outline, setOpen } from "./selection.svelte";
  import { store } from "./store.svelte";
  import { dayLabel } from "./time";
  import { track } from "./track";
  import { focusRoot, ui } from "./ui.svelte";
  import { switchTo, view } from "./view.svelte";
  import EntryView from "./Entry.svelte";
  import Editor from "./Editor.svelte";
  import FocusMark from "./FocusMark.svelte";
  import Keys from "./Keys.svelte";

  // Follow the tail: switching threads selects the newest row, and a new entry arriving while
  // the newest was selected moves the selection along.
  let lastView: string | undefined;
  let prevLast: string | null = null;
  $effect(() => {
    const at = view.current?.id ?? "";
    const last = outline.rows.at(-1)?.key ?? null;
    untrack(() => {
      if (at !== lastView) {
        lastView = at;
        outline.selectedKey = last;
        compose.extra = [];
        ui.editing = null;
      } else if (outline.selectedKey === null || outline.selectedKey === prevLast) {
        outline.selectedKey = last;
      }
      prevLast = last;
    });
  });

  // Keep the selection in sight (the newest row: scrolled to the very bottom).
  $effect(() => {
    const i = outline.selIndex;
    const key = outline.selRow?.key;
    track(outline.rows.length, ui.editing);
    void tick().then(() => {
      const log = outline.log;
      if (i === outline.rows.length - 1) log?.scrollTo({ top: log.scrollHeight });
      else log?.querySelector(`[data-row="${CSS.escape(key ?? "")}"]`)?.scrollIntoView({ block: "nearest" });
    });
  });

  const save = (text: string): void => void saveEdit(text);
  const setMode = (m: VimMode): void => {
    ui.vimMode = m;
  };
</script>

{#snippet entryEditor()}
  {#if ui.editing?.kind === "entry"}
    <Editor
      bind:this={ui.editor}
      doc={store.model.get(ui.editing.id)?.text ?? ""}
      insert={ui.editing.insert}
      cursor={ui.editing.cursor}
      placeholder="Caption…"
      onsave={save}
      oncancel={cancelEdit}
      onmode={setMode}
      onboundary={handoff}
      hasneighbor={hasNeighbor}
    />
  {/if}
{/snippet}

<main bind:this={outline.log} class="scroll-quiet min-h-0 flex-1 overflow-y-auto border-t border-border px-0.5 py-1">
  {#if !outline.rows.length}
    <div class="space-y-1 px-1.5 py-2 text-muted-foreground">
      {#if view.current}
        <p class="flex gap-3"><span><Keys keys="o" /> write</span><span><Keys keys="N" /> sub-thread</span></p>
      {:else}
        <p>No threads yet.</p>
        <p><Keys keys="Space" /> find or create a thread</p>
        <p><Keys keys="?" /> all keys</p>
      {/if}
    </div>
  {/if}
  {#each outline.rows as row, i (row.key)}
    {#each outline.layout.before.get(i) ?? [] as m (m.key)}
      <FocusMark mark={m} now={ui.now} />
    {/each}
    {#if !view.current && row.depth === 0 && sectionStart(outline.rows, i)}
      <div class="px-2 pt-2 pb-0.5 text-[0.625rem] font-medium text-foreground/70 first:pt-0.5">
        {row.thread ? "Threads" : "No thread"}
      </div>
    {/if}
    {#if outline.dayBreak(i)}
      <div class="px-2 pt-1 pb-0.5 text-[0.625rem] font-medium tracking-wide text-muted-foreground/70 uppercase">
        {dayLabel(row.entry.createdAt)}
      </div>
    {/if}
    <div data-row={row.key}>
      <EntryView
        entry={row.entry}
        rev={store.rev}
        context={row.context}
        depth={row.depth}
        threadRow={row.thread}
        expanded={row.expanded}
        selected={row.key === outline.selRow?.key}
        focused={ui.windowFocused && !ui.composerFocused && !ui.overlay}
        onselect={() => {
          outline.selectedKey = row.key;
          focusRoot();
        }}
        ontoggle={() => setOpen(row.key, !row.expanded)}
        onjump={switchTo}
        editor={ui.editing?.kind === "entry" && ui.editing.key === row.key ? entryEditor : undefined}
      />
      {#if openAndEmpty(outline.rows, i)}
        <div class="flex gap-1.5 px-1.5 pb-0.5 text-muted-foreground/60">
          <div class="w-8 shrink-0"></div>
          <div class="flex items-center gap-1" style:padding-left="{(row.depth + 1) * 12}px">
            <span class="mr-1.5 italic">Empty</span><Keys keys="↵" />go in to write
          </div>
        </div>
      {/if}
    </div>
  {/each}
  {#each outline.layout.after as m (m.key)}
    <FocusMark mark={m} now={ui.now} />
  {/each}
</main>
