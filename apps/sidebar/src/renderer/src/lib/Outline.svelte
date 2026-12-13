<script lang="ts">
  // The log: an outline of the thread on screen (or at Today, the day's plan and then everything
  // else: Recent, By area with its quiet line, No thread; a day gone by, its record; or every pin;
  // or with a filter on, what it finds, as one log), with day and section headings, and the
  // in-place editor.
  import { Copy } from "@context/dev-review";
  import { Icon, Tooltip } from "@context/ui";
  import { tick, untrack } from "svelte";
  import { pinOf } from "$shared/pins";
  import { editableText } from "$shared/titles";
  import { copyPlain } from "./copy";
  import { cancelEdit, handoff, hasNeighbor, keepEditing, saveEdit } from "./edit";
  import type { VimMode } from "./editor";
  import { pinEditing } from "./entry-commands";
  import { setOpen } from "./folding";
  import { into } from "./goto";
  import { shiftEditing } from "./nesting";
  import { openNew } from "./newrow";
  import {
    arrivalKey,
    INDENT,
    isDirectorySection,
    isGroup,
    isPinSection,
    isRow,
    type Line,
    type Row,
    type Section,
  } from "./outline";
  import { toggleSection } from "./outline-commands";
  import { ancestorTrail } from "./outlinepath";
  import { hasKeys, thisPane } from "./panes.svelte";
  import { termOf } from "./pinview";
  import type { RootMark } from "./rootlayout";
  import { applyOutlinePointerClick } from "./range";
  import { isLineSelected, rowRadiusClass } from "./rowmark";
  import { keepShown } from "./selection.svelte";
  import { store } from "./store.svelte";
  import { tally } from "./tally";
  import { clock, dayLabel } from "./time";
  import { liveEntryCount } from "./today";
  import { track } from "./track";
  import { focusRoot, ui } from "./ui.svelte";
  import { switchTo } from "./view.svelte";
  import CrossPosts from "./CrossPosts.svelte";
  import Editor from "./Editor.svelte";
  import EntryView from "./Entry.svelte";
  import GlanceHeading from "./GlanceHeading.svelte";
  import Keys from "./Keys.svelte";
  import LineMark from "./LineMark.svelte";
  import NewRow from "./NewRow.svelte";
  import QuietRow from "./QuietRow.svelte";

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
  function selectLine(key: string, e?: MouseEvent): void {
    if (ui.editing) ui.editor?.commit(); // clicking away from an open editor saves it
    const next = applyOutlinePointerClick(
      outline.rows,
      outline.selectedKey,
      { anchor: outline.anchor, toggledKeys: outline.toggledKeys },
      key,
      { shiftKey: Boolean(e?.shiftKey), toggleKey: Boolean(e && (e.metaKey || e.ctrlKey)) },
    );
    outline.selectedKey = next.selectedKey;
    outline.anchor = next.anchor;
    outline.toggledKeys = next.toggledKeys;
    focusRoot();
  }

  /** Timestamp of a line that carries a day/time divider (Row or its leading GroupLine). */
  function breakTimestamp(line: Line): string | undefined {
    if (isRow(line)) return line.entry.createdAt;
    if (isGroup(line)) return store.model.get(line.firstEntry)?.createdAt;
    return undefined;
  }

  // Follow the tail: switching threads, or arriving at a day (it's a log too, its timeline at the
  // bottom), selects the newest row, scrolled to the very bottom; in the pins view, the first row.
  // A new entry arriving while the newest was selected moves the selection along. Closing the pins
  // view goes back to the row that was selected under it.
  let lastView: string | undefined;
  let prevLast: string | null = null;
  /** The view the pins view is open over, and the row selected there. */
  let under: { at: string | undefined; key: string | null } | null = null;

  const isThreadsAt = (v: string | undefined): boolean => v?.startsWith("threads:") ?? false;

  /** Arriving at `at` from another view: where the selection lands. */
  function arriveAt(at: string, arrive: string | null): string | null {
    const back = under?.at === at && outline.rows.some((r) => r.key === under?.key) ? under.key : null;
    if (isThreadsAt(at) && isThreadsAt(lastView)) return arrive;
    under = at === "pins" || isThreadsAt(at) ? { at: lastView, key: outline.selectedKey } : null;
    return back ?? arrive;
  }

  $effect(() => {
    const at =
      view.over === "threads"
        ? `threads:${view.threadSort}`
        : (view.over ?? view.id ?? `${view.glance ? "glance" : view.span}:${view.looking ?? "today"}`);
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

  /** Row index to keep mounted & visible: when writing a new row (`o`/`O`), its anchor (`at`) may
   *  differ from `selIndex` (e.g. the last child of a parent's subtree, or before Linked from). */
  function revealIndex(): number {
    if (here && ui.editing?.kind === "new") {
      const at = ui.editing.at;
      if (at === null) return outline.rows.length - 1;
      const idx = outline.rows.findIndex((r) => r.key === at);
      if (idx >= 0) return idx;
    }
    return outline.selIndex;
  }

  // Keep the selection (or active new-row editor) mounted and in sight above the floating composer.
  $effect(() => {
    const editing = ui.editing;
    const isNew = here && editing?.kind === "new";
    const i = revealIndex();
    const key = outline.selLine?.key;
    track(outline.rows.length, editing);
    inview.reveal(i);
    void tick().then(() => {
      const log = outline.log;
      if (!log) return;
      if (isNew) {
        log.querySelector("[data-new-row]")?.scrollIntoView({ block: "nearest" });
      } else if (i === outline.rows.length - 1) {
        log.scrollTo({ top: log.scrollHeight });
      } else {
        log.querySelector(`[data-row="${CSS.escape(key ?? "")}"]`)?.scrollIntoView({ block: "nearest" });
      }
      if (inview.on) inview.scrolled(log.scrollTop);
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
    {@const target = store.model.get(ui.editing.id)}
    <Editor
      bind:this={ui.editor}
      entry={ui.editing.id}
      doc={target ? editableText(target, store.model.buffers.has(target.id)) : ""}
      insert={ui.editing.insert}
      cursor={ui.editing.cursor}
      onsave={save}
      oncancel={cancelEdit}
      onpin={pinEditing}
      onmode={setMode}
      onboundary={handoff}
      ondraft={keepEditing}
      hasneighbor={hasNeighbor}
      onnext={(text: string) => void saveEdit(text).then(() => openNew(false))}
      onshift={(text: string, dir: 1 | -1) => void shiftEditing(text, dir)}
    />
  {/if}
{/snippet}

{#snippet newRow()}
  {#if ui.editing?.kind === "new"}{#key ui.editing}<NewRow row={ui.editing} {focused} onmode={setMode} />{/key}{/if}
{/snippet}

{#snippet rootMarkLine(m: RootMark)}
  <div class="flex items-center gap-1.5 px-1.5 py-px text-2xs text-muted-foreground/70">
    <Icon name="calendar-clock" class="size-3 shrink-0" /><Copy
      id="sidebar.root_mark.waiting"
      params={{ count: m.waiting }}
    />
  </div>
{/snippet}

{#snippet divider(day: string | undefined, time: string | undefined)}
  <div class="flex items-center justify-center gap-1.5 px-2 pt-2 pb-0.5 text-2xs text-muted-foreground/70">
    {#if day}<span class="font-sans font-medium tracking-wide uppercase">{dayLabel(day)}</span>{/if}
    {#if time}<span class="font-sans tabular-nums">{clock(time)}</span>{/if}
  </div>
{/snippet}

{#snippet sectionHeading(
  heading: Section,
  folded: number | undefined,
  selected: boolean,
  top: boolean,
  onselect: () => void,
)}
  <LineMark {selected} {focused} entry="heading" class={top ? "mt-0" : "mt-2"}>
    <Tooltip
      label={copyPlain("sidebar.section_heading.title", undefined, folded !== undefined ? "folded" : "open")}
      side="top"
      class="flex w-full"
    >
      <button
        type="button"
        aria-label={copyPlain("sidebar.section_heading.title", undefined, folded !== undefined ? "folded" : "open")}
        class="flex w-full items-center gap-1 py-0.5 text-left text-2xs font-medium text-foreground/70 hover:text-foreground"
        use:tally={"fold.section"}
        onclick={() => {
          onselect();
          toggleSection(heading);
        }}
      >
        <Copy id="sidebar.section.{heading}" />{#if folded}<span
            class="font-sans font-normal tabular-nums text-muted-foreground/70"
          >
            {folded}
          </span><Icon name="chevron-right" class="size-3 text-muted-foreground/70" />{/if}
      </button>
    </Tooltip>
  </LineMark>
{/snippet}

{#snippet earlierNotice(row: Row)}
  <div class="flex pr-1.5 pb-0.5 pl-0.5 text-2xs text-muted-foreground/70">
    <Tooltip label={copyPlain("sidebar.earlier.title")} side="top">
      <button
        type="button"
        class="flex items-center gap-1 hover:text-foreground"
        style:padding-left="{(row.visualDepth + 1) * INDENT}px"
        use:tally={"fold.earlier"}
        onclick={() => switchTo(row.entry.id)}
      >
        <Copy id="sidebar.earlier.count" params={{ count: row.earlier ?? 0 }} /><Keys keys="↵" class="h-3.5" /><Copy
          id="sidebar.earlier.go_in"
        />
      </button>
    </Tooltip>
  </div>
{/snippet}

{#snippet emptyHints()}
  <div class="space-y-1 px-1.5 py-2 text-muted-foreground">
    {#if outline.found}
      <p class="flex gap-3">
        <span><Copy id="sidebar.empty.filter_none" /></span>
        <span><Keys keys="/" /> <Copy id="sidebar.empty.filter_change" /></span>
      </p>
    {:else if view.current}
      <p class="flex gap-3">
        <span><Keys keys="o" /> <Copy id="sidebar.empty.write" /></span>
        <span><Keys keys="N" /> <Copy id="sidebar.empty.sub_thread" /></span>
      </p>
    {:else if view.pins}
      <p class="flex items-center gap-1">
        <Copy id="sidebar.empty.pins_prefix" />
        <Keys keys="P" />
        <Copy id="sidebar.empty.pins_suffix" />
      </p>
    {:else if !view.over}
      <!-- (A day's, week's or month's thread not made yet: the first thing written makes it.) -->
      {#if view.kind === "past"}<p><Copy id="sidebar.empty.past_day" /></p>{:else}<p>
          <Keys keys="o" />
          <Copy id="sidebar.empty.write" />
        </p>{/if}
    {:else}
      <p><Copy id="sidebar.empty.no_threads" /></p>
      <p><Keys keys="Space" /> <Copy id="sidebar.empty.find_thread" /></p>
      <p><Keys keys="?" /> <Copy id="sidebar.empty.all_keys" /></p>
    {/if}
  </div>
{/snippet}

{#snippet block(line: Line, i: number)}
  {#each outline.rootLayout.before.get(i) ?? [] as m (m.key)}
    {@render rootMarkLine(m)}
  {/each}
  {#if newAt(line.key, true)}{@render newRow()}{/if}
  {#if outline.dayBreak(i) || outline.timeBreak(i)}
    {@const ts = breakTimestamp(line)}
    {#if ts}
      {@render divider(outline.dayBreak(i) ? ts : undefined, outline.timeBreak(i) ? ts : undefined)}
    {/if}
  {/if}
  {#if isRow(line)}
    {@render entryRow(line, i)}
  {:else if isGroup(line)}
    <div data-row={line.key}>
      <CrossPosts
        threads={line.parents}
        depth={line.visualDepth}
        selected={lineSelected(line.key)}
        {focused}
        folded={!line.expanded}
        count={line.count}
        privateGroup={Boolean(line.private)}
        onselect={() => selectLine(line.key)}
        ontoggle={() => setOpen(line.key, !line.expanded)}
        onjump={(thread: string) => void into(thread, line.firstEntry)}
      />
    </div>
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
      {@render sectionHeading(line.heading, line.folded, lineSelected(line.key), i === 0, () => selectLine(line.key))}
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
  <div data-row={row.key}>
    <EntryView
      entry={row.entry}
      rev={store.rev}
      context={row.context}
      depth={row.visualDepth}
      threadRow={row.thread}
      privateRow={row.private}
      directory={row.depth === 0 && isDirectorySection(row.section)}
      expanded={row.expanded}
      term={termOfRow(row)}
      named={!!outline.found && row.depth === 0 && row.context !== (view.current?.id ?? undefined)}
      inAreas={row.inAreas}
      mirror={row.mirror}
      trail={row.depth === 0 && row.section === "largest" ? ancestorTrail(store.model, row.entry) : undefined}
      count={row.depth === 0 && row.section === "largest"
        ? liveEntryCount(store.model, row.entry.id, view.hidden)
        : undefined}
      today={view.today}
      selected={lineSelected(row.key, outline.range)}
      visual={outline.range.has(row.key)}
      radius={rowRadiusClass(outline.rows, i, outline.range)}
      {focused}
      onselect={(e: MouseEvent) => selectLine(row.key, e)}
      ontoggle={() => setOpen(row.key, !row.expanded)}
      onjump={(thread: string, entry?: string) => (entry ? void into(thread, entry) : switchTo(thread))}
      editor={here && ui.editing?.kind === "entry" && ui.editing.key === row.key ? entryEditor : undefined}
    />
    {#if row.expanded && row.earlier}{@render earlierNotice(row)}{/if}
  </div>
{/snippet}

<main
  bind:this={outline.log}
  bind:clientHeight={inview.height}
  onscroll={() => inview.on && outline.log && inview.scrolled(outline.log.scrollTop)}
  class="scroll-quiet min-h-0 flex-1 overflow-y-auto px-2 pt-1 scroll-pt-2 {ui.composerFocused
    ? 'pb-44 scroll-pb-44'
    : 'pb-24 scroll-pb-24'}"
>
  {#if !outline.rows.length && !outline.rootLayout.after.length}
    {@render emptyHints()}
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
    {@render rootMarkLine(m)}
  {/each}
</main>
