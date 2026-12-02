<script lang="ts">
  // The log: an outline of the thread on screen (or at Today, the day's plan and then everything
  // else: Recent, By area with its quiet line, No thread; a day gone by, its record; or every pin;
  // or with a filter on, what it finds, as one log), with day and section headings, and the
  // in-place editor.
  import { tick, untrack } from "svelte";
  import { Copy } from "@context/dev-review";
  import { pinOf } from "$shared/pins";
  import { cancelEdit, handoff, hasNeighbor, keepEditing, saveEdit } from "./edit";
  import type { VimMode } from "./editor";
  import { arrivalKey, isPinSection, isRow, type Line, type Row } from "./outline";
  import { openAndEmpty } from "./openfolds";
  import { termOf } from "./pinview";
  import { keepShown } from "./selection.svelte";
  import { setOpen } from "./folding";
  import { hasKeys, thisPane } from "./panes.svelte";
  import { store } from "./store.svelte";
  import { track } from "./track";
  import { pinEditing } from "./pinkeys";
  import { focusRoot, ui, type NewRow as NewRowData } from "./ui.svelte";
  import { into } from "./goto";
  import { switchTo } from "./view.svelte";
  import EntryView from "./Entry.svelte";
  import Editor from "./Editor.svelte";
  import Divider from "./Divider.svelte";
  import Earlier from "./Earlier.svelte";
  import SectionHeading from "./SectionHeading.svelte";
  import GlanceHeading from "./GlanceHeading.svelte";
  import { isGlance } from "./glance";
  import RootMarkLine from "./RootMarkLine.svelte";
  import QuietRow from "./QuietRow.svelte";
  import EmptyHints from "./EmptyHints.svelte";
  import Keys from "./Keys.svelte";
  import { INDENT } from "./indent";
  import { computeCrossPostLayout, type NewCrossPostSlot } from "./crossposts";
  import NewRow from "./NewRow.svelte";
  import { openNew } from "./newrow";
  import { shiftEditing } from "./nesting";
  import { isLineSelected } from "./rowmark";

  const pane = thisPane();
  const { view, outline, inview } = pane;
  const sized = inview.sized;
  /** This pane has the keyboard: its selection shows as the one keys act on, and it edits. */
  const here = $derived(hasKeys(pane));
  /** This pane has keyboard focus (no overlay, composer unfocused, window focused). */
  const focused = $derived(here && ui.windowFocused && !ui.composerFocused && !ui.overlay);
  /** A new row is open in this pane (o / O): it holds the active highlight, not the line it opened from. */
  const writingNew = $derived(here && ui.editing?.kind === "new");
  const lineSelected = (key: string, range?: ReadonlySet<string>): boolean =>
    isLineSelected(key, { selKey: outline.selLine?.key, writingNew, range });
  function selectLine(key: string): void {
    if (ui.editing) ui.editor?.commit(); // clicking away from an open editor saves it
    outline.selectedKey = key;
    focusRoot();
  }
  /** How far in a row sits: at glance, a level under its section's heading. */
  const depthOf = (row: Row): number => row.depth + (view.atGlance && isGlance(row.section) ? 1 : 0);

  function newRowScope(at: string | null): string {
    const line = at === null ? undefined : outline.rows.find((l) => l.key === at);
    if (!line) return "";
    if (isRow(line)) return line.section ?? "";
    return "heading" in line ? line.heading : "";
  }

  function newRowSlot(editing: NewRowData): NewCrossPostSlot {
    const context = editing.into && "thread" in editing.into ? editing.into.thread : null;
    const scope =
      editing.into && "span" in editing.into
        ? `uncreated:${editing.into.span}:${editing.into.day}`
        : newRowScope(editing.at);
    return {
      at: editing.at,
      above: editing.above,
      depth: editing.depth,
      context,
      scope,
      extra: editing.choices?.extra ?? [],
    };
  }

  /** Coalesced CrossPosts headers across adjacent sibling rows and any active NewRow. */
  const crossPostLayout = $derived.by(() => {
    track(store.rev);
    const editing = here && ui.editing?.kind === "new" ? ui.editing : undefined;
    const newRow = editing ? newRowSlot(editing) : undefined;
    const range = outline.range;
    return computeCrossPostLayout({
      rows: outline.rows,
      model: store.model,
      depthOf,
      hasBeforeBreak: (i) => (outline.rootLayout.before.get(i)?.length ?? 0) > 0,
      hasDividerBreak: (i) => outline.dayBreak(i) || outline.timeBreak(i),
      isSelected: (key) => lineSelected(key, range),
      ...(newRow ? { newRow } : {}),
    });
  });

  // Follow the tail: switching threads, or arriving at a day (it's a log too, its timeline at the
  // bottom), selects the newest row, scrolled to the very bottom; in the pins view, the first row.
  // A new entry arriving while the newest was selected moves the selection along. Closing the pins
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
    const at = view.over ?? view.id ?? `${view.glance ? "glance" : view.span}:${view.looking ?? "today"}`;
    const last = outline.rows.at(-1)?.key ?? null;
    untrack(() => {
      // (At glance, the day's heading.)
      const arrive = view.atGlance ? "section:today" : view.current || !view.over ? last : arrivalKey(outline.rows);
      if (at !== lastView) {
        outline.selectedKey = arriveAt(at, arrive);
        lastView = at;
        if (here) ui.editing = null;
      } else if (outline.selectedKey === null) {
        outline.selectedKey = arrive;
      } else if (outline.selectedKey === prevLast) {
        outline.selectedKey = last;
      }
      prevLast = last;
    });
  });

  // A row the filter hides can't stay selected.
  $effect(() => keepShown(outline));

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
  /** The row being written in place goes here: after this line (`above`: before it). */
  const newAt = (key: string | null, above: boolean): boolean =>
    here && ui.editing?.kind === "new" && ui.editing.at === key && ui.editing.above === above;
</script>

<!-- A heading is closer to the top of the log than to rows above it. (In a long log each row
     sits in its own box, so the first heading is said, not found with first:.) -->
{#snippet entryEditor()}
  {#if ui.editing?.kind === "entry"}
    <Editor
      bind:this={ui.editor}
      entry={ui.editing.id}
      doc={store.model.get(ui.editing.id)?.text ?? ""}
      insert={ui.editing.insert}
      cursor={ui.editing.cursor}
      onsave={save}
      oncancel={cancelEdit}
      onpin={pinEditing}
      onmode={setMode}
      onboundary={handoff}
      ondraft={keepEditing}
      hasneighbor={hasNeighbor}
      onnext={(text: string) => void saveEdit(text).then(() => openNew(false, true))}
      onshift={(text: string, dir: 1 | -1) => void shiftEditing(text, dir)}
    />
  {/if}
{/snippet}

{#snippet newRow()}
  {#if ui.editing?.kind === "new"}{#key ui.editing}<NewRow
        row={ui.editing}
        {focused}
        crossPost={crossPostLayout.forNew}
        parentIndented={!!(ui.editing.parent && crossPostLayout.forRow.get(ui.editing.parent)?.indented)}
        onmode={setMode}
      />{/key}{/if}
{/snippet}

{#snippet block(line: Line, i: number)}
  {#each outline.rootLayout.before.get(i) ?? [] as m (m.key)}
    <RootMarkLine mark={m} />
  {/each}
  {#if newAt(line.key, true)}{@render newRow()}{/if}
  {#if isRow(line)}
    {@render entryRow(line, i)}
  {:else if "heading" in line && line.said}
    <div data-row={line.key}>
      <GlanceHeading
        heading={line.heading}
        folded={line.folded !== undefined}
        said={line.said}
        selected={lineSelected(line.key)}
        {focused}
        onselect={() => selectLine(line.key)}
      />
    </div>
  {:else if "heading" in line}
    <div data-row={line.key}>
      <SectionHeading
        heading={line.heading}
        folded={line.folded}
        selected={lineSelected(line.key)}
        {focused}
        top={i === 0}
        onselect={() => selectLine(line.key)}
      />
    </div>
  {:else}
    <div data-row={line.key}>
      <QuietRow
        count={line.quiet}
        words={line.words}
        expanded={line.expanded}
        selected={lineSelected(line.key)}
        {focused}
        onselect={() => selectLine(line.key)}
        ontoggle={() => setOpen(line.key, !line.expanded)}
      />
    </div>
  {/if}
  {#if newAt(line.key, false)}{@render newRow()}{/if}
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
      depth={depthOf(row)}
      threadRow={row.thread}
      expanded={row.expanded}
      term={termOfRow(row)}
      named={!!outline.found && row.depth === 0 && row.context !== (view.current?.id ?? undefined)}
      inAreas={row.inAreas}
      mirror={row.mirror}
      crossPost={crossPostLayout.forRow.get(row.key)}
      today={view.today}
      selected={lineSelected(row.key, outline.range)}
      {focused}
      onselect={() => selectLine(row.key)}
      ontoggle={() => setOpen(row.key, !row.expanded)}
      onjump={(thread: string, entry?: string) => (entry ? void into(thread, entry) : switchTo(thread))}
      editor={here && ui.editing?.kind === "entry" && ui.editing.key === row.key ? entryEditor : undefined}
    />
    {#if row.expanded && row.earlier}<Earlier {row} />{/if}
    {#if openAndEmpty(outline.rows, i)}
      <div class="flex pr-1.5 pb-0.5 pl-0.5 text-muted-foreground/60">
        <div class="flex items-center gap-1" style:padding-left="{(depthOf(row) + 1) * INDENT}px">
          {#if row.section === "areas"}<span class="mr-1.5 italic">
              <Copy id="sidebar.outline.no_threads_in" />
            </span><Keys keys="↵" /><Copy id="sidebar.outline.go_in" />
          {:else}<span class="mr-1.5 italic"><Copy id="sidebar.outline.empty" /></span><Keys keys="↵" /><Copy
              id="sidebar.outline.go_in_to_write"
            />{/if}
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
    <EmptyHints />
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
  {#if newAt(null, false)}{@render newRow()}{/if}
  {#each outline.rootLayout.after as m (m.key)}
    <RootMarkLine mark={m} />
  {/each}
</main>
