<script lang="ts">
  // The log: an outline of the thread on screen (or at Today, the day's plan and then everything
  // else; a day gone by, its record; or every pin), with time spent in the thread among its
  // entries, day and section headings, and the in-place editor.
  import { tick, untrack } from "svelte";
  import { pinOf } from "$shared/pins";
  import { compose } from "./compose.svelte";
  import { cancelEdit, handoff, hasNeighbor, saveEdit } from "./edit";
  import type { VimMode } from "./editor";
  import {
    arrivalKey,
    isDaySection,
    isPinSection,
    openAndEmpty,
    SECTION_NAMES,
    type RootMark,
    type Row,
  } from "./outline";
  import { termOf } from "./pinview";
  import { keepShown, outline, setOpen } from "./selection.svelte";
  import { store } from "./store.svelte";
  import { track } from "./track";
  import { pinEditing } from "./pinkeys";
  import { focusRoot, ui } from "./ui.svelte";
  import { switchTo, view } from "./view.svelte";
  import { tally } from "./tally";
  import EntryView from "./Entry.svelte";
  import Editor from "./Editor.svelte";
  import Divider from "./Divider.svelte";
  import FocusMark from "./FocusMark.svelte";
  import Keys from "./Keys.svelte";
  import CalendarClock from "@lucide/svelte/icons/calendar-clock";

  // Follow the tail: switching threads selects the newest row (arriving at Today, or at another
  // day, the first row that asks for something, if any; in the pins view, the first row), and a
  // new entry arriving while the newest was selected moves the selection along. Closing the pins
  // view goes back to the row that was selected under it.
  let lastView: string | undefined;
  let prevLast: string | null = null;
  /** The view the pins view is open over, and the row selected there. */
  let under: { at: string | undefined; key: string | null } | null = null;

  /** Arriving at `at` from another view: where the selection lands. */
  function arriveAt(at: string, arrive: string | null): string | null {
    const back = under?.at === at && outline.rows.some((r) => r.key === under?.key) ? under.key : null;
    under = at === "pins" ? { at: lastView, key: outline.selectedKey } : null;
    return back ?? arrive;
  }

  $effect(() => {
    const at = view.pins ? "pins" : (view.current?.id ?? `day:${view.looking ?? "today"}`);
    const last = outline.rows.at(-1)?.key ?? null;
    untrack(() => {
      const arrive = view.current ? last : arrivalKey(outline.rows);
      if (at !== lastView) {
        outline.selectedKey = arriveAt(at, arrive);
        lastView = at;
        compose.extra = [];
        ui.editing = null;
      } else if (outline.selectedKey === null) {
        outline.selectedKey = arrive;
      } else if (outline.selectedKey === prevLast) {
        outline.selectedKey = last;
      }
      prevLast = last;
    });
  });

  // A row the filter hides can't stay selected.
  $effect(keepShown);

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

  /** A pin's row (Today's Pins due, the pins view): its term, at the right. */
  function termOfRow(row: Row) {
    const pin = row.depth === 0 && isPinSection(row.section) && pinOf(store.model, row.entry.id, row.context);
    return pin ? termOf(store.model, pin, view.today) : undefined;
  }

  const save = (text: string): void => void saveEdit(text);
  const setMode = (m: VimMode): void => {
    ui.vimMode = m;
  };
</script>

{#snippet rootMark(m: RootMark)}
  {#if "heading" in m}
    <div class="px-2 pt-2 pb-0.5 text-[0.625rem] font-medium text-foreground/70 first:pt-0.5">
      {SECTION_NAMES[m.heading]}
    </div>
  {:else if "empty" in m}
    <div class="flex items-center gap-1 px-1.5 py-px text-[0.625rem] text-muted-foreground/70">
      Nothing planned yet: <Keys keys="c" class="h-3.5" /> on a row puts it on {view.kind === "today"
        ? "today's"
        : "this day's"} plan
    </div>
  {:else}
    <div class="flex items-center gap-1.5 px-1.5 py-px text-[0.625rem] text-muted-foreground/70">
      <CalendarClock class="size-3 shrink-0" />{m.waiting} waiting for later days
    </div>
  {/if}
{/snippet}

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
      onpin={pinEditing}
      onmode={setMode}
      onboundary={handoff}
      hasneighbor={hasNeighbor}
    />
  {/if}
{/snippet}

<main bind:this={outline.log} class="scroll-quiet min-h-0 flex-1 overflow-y-auto border-t border-border px-0.5 py-1">
  {#if !outline.rows.length && !outline.rootLayout.after.length}
    <div class="space-y-1 px-1.5 py-2 text-muted-foreground">
      {#if view.current && outline.allRows.length}
        <p class="flex gap-3"><span>Nothing matches the filter</span><span><Keys keys="/" /> change it</span></p>
      {:else if view.current}
        <p class="flex gap-3"><span><Keys keys="o" /> write</span><span><Keys keys="N" /> sub-thread</span></p>
      {:else if view.pins}
        <p class="flex items-center gap-1">Nothing pinned yet: <Keys keys="P" /> on an entry in a thread</p>
      {:else if view.kind === "past"}
        <p>Nothing planned or tracked that day</p>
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
    {#each outline.rootLayout.before.get(i) ?? [] as m (m.key)}
      {@render rootMark(m)}
    {/each}
    {#if outline.dayBreak(i) || outline.timeBreak(i)}
      <Divider
        day={outline.dayBreak(i) ? row.entry.createdAt : undefined}
        time={outline.timeBreak(i) ? row.entry.createdAt : undefined}
      />
    {/if}
    <div data-row={row.key}>
      <EntryView
        entry={row.entry}
        rev={store.rev}
        context={row.context}
        depth={row.depth}
        threadRow={row.thread}
        expanded={row.expanded}
        plan={row.depth === 0 && isDaySection(row.section) ? view.rowPlans.get(row.entry.id) : undefined}
        term={termOfRow(row)}
        today={view.today}
        selected={row.key === outline.selRow?.key}
        timed={outline.timeBreak(i)}
        focused={ui.windowFocused && !ui.composerFocused && !ui.overlay}
        onselect={() => {
          outline.selectedKey = row.key;
          focusRoot();
        }}
        ontoggle={() => setOpen(row.key, !row.expanded)}
        onjump={switchTo}
        editor={ui.editing?.kind === "entry" && ui.editing.key === row.key ? entryEditor : undefined}
      />
      {#if row.expanded && row.earlier}
        <div class="flex px-1.5 pb-0.5 text-[0.625rem] text-muted-foreground/70">
          <button
            class="flex items-center gap-1 hover:text-foreground"
            style:padding-left="{(row.depth + 1) * 12}px"
            title="Go in to see them all"
            use:tally={"fold.earlier"}
            onclick={() => switchTo(row.entry.id)}
            >{row.earlier} earlier, <Keys keys="↵" class="h-3.5" /> to go in</button
          >
        </div>
      {/if}
      {#if openAndEmpty(outline.rows, i)}
        <div class="flex px-1.5 pb-0.5 text-muted-foreground/60">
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
  {#each outline.rootLayout.after as m (m.key)}
    {@render rootMark(m)}
  {/each}
</main>
