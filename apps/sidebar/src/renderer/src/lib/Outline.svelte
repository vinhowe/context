<script lang="ts">
  // The log: an outline of the thread on screen (or at Today, the day's plan and then everything
  // else: Recent, By area with its quiet line, No thread; a day gone by, its record; or every pin;
  // or with a filter on, what it finds, as one log), with time spent in the thread among its
  // entries, day and section headings, and the in-place editor.
  import { tick, untrack } from "svelte";
  import { pinOf } from "$shared/pins";
  import { compose } from "./compose.svelte";
  import { cancelEdit, handoff, hasNeighbor, keepEditing, saveEdit } from "./edit";
  import type { VimMode } from "./editor";
  import {
    arrivalKey,
    isDaySection,
    isPinSection,
    isRow,
    openAndEmpty,
    type Line,
    type RootMark,
    type Row,
  } from "./outline";
  import { termOf } from "./pinview";
  import { inview, sized } from "./inview.svelte";
  import { keepShown, outline, setOpen, showFewer, showMore } from "./selection.svelte";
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
  import TaskFold from "./TaskFold.svelte";
  import SectionHeading from "./SectionHeading.svelte";
  import MoreRow from "./MoreRow.svelte";
  import TaskMark from "./TaskMark.svelte";
  import QuietRow from "./QuietRow.svelte";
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
    under = at === "pins" || at === "threads" ? { at: lastView, key: outline.selectedKey } : null;
    return back ?? arrive;
  }

  $effect(() => {
    const at = view.over ?? view.current?.id ?? `day:${view.looking ?? "today"}`;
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

  // Keep the selection in sight (the newest row: scrolled to the very bottom). In a long log, the
  // rows around it are rendered first (inview.svelte.ts), and where it scrolled to is taken in at
  // once, not a frame later.
  $effect(() => {
    const i = outline.selIndex;
    const key = outline.selLine?.key;
    track(outline.rows.length, ui.editing);
    inview.reveal(i);
    void tick().then(() => {
      const log = outline.log;
      if (i === outline.rows.length - 1) log?.scrollTo({ top: log.scrollHeight });
      else log?.querySelector(`[data-row="${CSS.escape(key ?? "")}"]`)?.scrollIntoView({ block: "nearest" });
      if (log && inview.on) inview.scrolled(log.scrollTop);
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

<!-- A heading is closer to the top of the log than to rows above it. (In a long log each row
     sits in its own box, so the first heading is said, not found with first:.) -->
{#snippet rootMark(m: RootMark)}
  {#if "empty" in m}
    <div class="flex items-center gap-1 px-1.5 py-px text-[0.625rem] text-muted-foreground/70">
      Nothing planned yet: <Keys keys="c" class="h-3.5" /> on a row puts it on {view.kind === "today"
        ? "today's"
        : "this day's"} plan
    </div>
  {:else if "part" in m}
    <div class="px-1.5 pt-1 text-[0.625rem] text-muted-foreground/70">{m.part[0]?.toUpperCase()}{m.part.slice(1)}</div>
  {:else if "now" in m}
    <div class="mx-1.5 my-px flex items-center gap-1" title="Now">
      <div class="size-1.5 rounded-full bg-red-500/80"></div>
      <div class="h-px flex-1 bg-red-500/50"></div>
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
      ondraft={keepEditing}
      hasneighbor={hasNeighbor}
    />
  {/if}
{/snippet}

{#snippet block(line: Line, i: number)}
  {#each outline.layout.before.get(i) ?? [] as m (m.key)}
    <FocusMark mark={m} now={ui.now} />
  {/each}
  {#each outline.rootLayout.before.get(i) ?? [] as m (m.key)}
    {@render rootMark(m)}
  {/each}
  {#if isRow(line)}
    {@render entryRow(line, i)}
  {:else if "heading" in line}
    <div data-row={line.key}>
      <SectionHeading
        heading={line.heading}
        folded={line.folded}
        selected={line.key === outline.selLine?.key}
        focused={ui.windowFocused && !ui.composerFocused && !ui.overlay}
        top={i === 0}
        onselect={() => {
          outline.selectedKey = line.key;
          focusRoot();
        }}
      />
    </div>
  {:else if "more" in line}
    <div data-row={line.key}>
      <MoreRow
        more={line.more}
        selected={line.key === outline.selLine?.key}
        focused={ui.windowFocused && !ui.composerFocused && !ui.overlay}
        onselect={() => {
          outline.selectedKey = line.key;
          focusRoot();
        }}
        expanded={line.expanded}
        list={line.section}
        onmore={() => showMore(line.section)}
        onfewer={() => showFewer(line.section)}
      />
    </div>
  {:else if "tasks" in line || "task" in line}
    {@const selected = line.key === outline.selLine?.key}
    {@const focused = ui.windowFocused && !ui.composerFocused && !ui.overlay}
    {@const onselect = () => {
      outline.selectedKey = line.key;
      focusRoot();
    }}
    <div data-row={line.key}>
      {#if "tasks" in line}
        <TaskFold
          group={line.tasks}
          now={ui.now}
          open={line.expanded}
          {selected}
          {focused}
          {onselect}
          ontoggle={() => setOpen(line.key, !line.expanded)}
        />
      {:else}
        <TaskMark mark={line.task} now={ui.now} inside={line.depth > 0} {selected} {focused} {onselect} />
      {/if}
    </div>
  {:else}
    <div data-row={line.key}>
      <QuietRow
        count={line.quiet}
        expanded={line.expanded}
        selected={line.key === outline.selLine?.key}
        focused={ui.windowFocused && !ui.composerFocused && !ui.overlay}
        onselect={() => {
          outline.selectedKey = line.key;
          focusRoot();
        }}
        ontoggle={() => setOpen(line.key, !line.expanded)}
      />
    </div>
  {/if}
{/snippet}

{#snippet entryRow(row: Row, i: number)}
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
      named={!!outline.found && row.depth === 0 && row.context !== (view.current?.id ?? undefined)}
      inAreas={row.inAreas}
      mirror={row.mirror}
      today={view.today}
      selected={row.key === outline.selLine?.key || outline.range.has(row.key)}
      timed={outline.timeBreak(i)}
      focused={ui.windowFocused && !ui.composerFocused && !ui.overlay}
      onselect={() => {
        if (ui.editing) ui.editor?.commit(); // clicking away from an open editor saves it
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
          onclick={() => switchTo(row.entry.id)}>{row.earlier} earlier, <Keys keys="↵" class="h-3.5" /> to go in</button
        >
      </div>
    {/if}
    {#if openAndEmpty(outline.rows, i)}
      <div class="flex px-1.5 pb-0.5 text-muted-foreground/60">
        <div class="flex items-center gap-1" style:padding-left="{(row.depth + 1) * 12}px">
          {#if row.section === "areas"}<span class="mr-1.5 italic">No threads in it</span><Keys keys="↵" />go in
          {:else}<span class="mr-1.5 italic">Empty</span><Keys keys="↵" />go in to write{/if}
        </div>
      </div>
    {/if}
  </div>
{/snippet}

<main
  bind:this={outline.log}
  bind:clientHeight={inview.height}
  onscroll={() => inview.on && outline.log && inview.scrolled(outline.log.scrollTop)}
  class="scroll-quiet min-h-0 flex-1 overflow-y-auto border-t border-border px-0.5 py-1"
>
  {#if !outline.rows.length && !outline.rootLayout.after.length}
    <div class="space-y-1 px-1.5 py-2 text-muted-foreground">
      {#if outline.found}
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
  {#if inview.on}
    <div style:height="{inview.span.above}px"></div>
    {#each inview.rows as row, j (row.key)}
      <div use:sized={row.key}>{@render block(row, inview.span.from + j)}</div>
    {/each}
    <div style:height="{inview.span.below}px"></div>
  {:else}
    {#each outline.rows as row, i (row.key)}
      {@render block(row, i)}
    {/each}
  {/if}
  {#each outline.layout.after as m (m.key)}
    <FocusMark mark={m} now={ui.now} />
  {/each}
  {#each outline.rootLayout.after as m (m.key)}
    {@render rootMark(m)}
  {/each}
</main>
