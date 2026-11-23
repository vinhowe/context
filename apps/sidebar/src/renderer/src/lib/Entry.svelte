<script lang="ts">
  // One row of the log: an entry, or a thread inside the one you're viewing (a fold you can
  // open in place with l / za, or go into with ↵). Rows nest by depth when folds are open. A line
  // done in the day's thread it's shown in reads as closed, as a crossed-off one does (daythreads.ts
  // in shared), and a challenge being answered has its answer line under it. A pin in the thread
  // it's shown under has a pin (amber when due); a pin's own row (the pins view) names its thread
  // and says its term on the right, and so does a filter's row
  // from another thread than the one on screen (its thread, or no thread, or overall). At Today,
  // a thread row shows the areas it's in, named (Recent), or where else it's filed (By area).
  import type { Snippet } from "svelte";
  import { stanceOf, titleOf, type Entry, type Id } from "$shared/model";
  import { pinnedHere } from "./pinmark";
  import { store } from "./store.svelte";
  import { renderMarkdown } from "./md";
  import { hasRefs, withRefs } from "./refchips";
  import { onResize } from "./resize";
  import type { Detail } from "./plantext";
  import { answerDay, doneOn } from "$shared/daythreads";
  import { ago, stamp } from "./time";
  import { linkIcons } from "./linkicons";
  import { rowClick } from "./rowclick";
  import { track } from "./track";
  import { Badge } from "$lib/components/ui/badge";
  import { pinBorder, STANCE_TONE, stanceRow } from "./stance";
  import { tally } from "./tally";
  import { used } from "./usage";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import ChevronUp from "@lucide/svelte/icons/chevron-up";
  import AreaNames from "./AreaNames.svelte";
  import PinMark from "./PinMark.svelte";
  import Details from "./Details.svelte";
  import Pictures from "./Pictures.svelte";
  import { ui } from "./ui.svelte";
  import { hasKeys, thisPane } from "./panes.svelte";
  import WritingMark from "./WritingMark.svelte";
  import AnswerLine from "./AnswerLine.svelte";
  import Mirror from "./Mirror.svelte";
  import ThreadTitle from "./ThreadTitle.svelte";
  import Keys from "./Keys.svelte";

  const pane = thisPane();
  const { view } = pane;

  const OVERALL = "Pinned overall, above any one thread";
  const {
    entry,
    rev,
    context,
    depth = 0,
    threadRow = false,
    expanded = false,
    term,
    named = false,
    inAreas = [],
    mirror = [],
    today,
    selected,
    timed = false,
    focused,
    editor,
    onselect,
    ontoggle,
    onjump,
  }: {
    entry: Entry;
    /** Store revision: entries are mutable model objects, so this is what signals a change. */
    rev: number;
    /** The thread this row is shown under (stance and "also in" are relative to it). */
    context: Id | null;
    depth?: number;
    threadRow?: boolean;
    expanded?: boolean;
    /** A pin's own row: its term (the thread it's pinned in is `context`). */
    term?: Detail;
    /** It names its thread (a filter's row, from elsewhere than the thread on screen). */
    named?: boolean;
    /** At Today, the areas it's in (Recent), and where else it's filed (By area). */
    inAreas?: readonly Id[];
    mirror?: readonly Id[];
    /** The day it is (a pin is due from the end of its term). */
    today: string;
    selected: boolean;
    /** Its time is shown just above it (it starts a sitting), so it needn't say it again. */
    timed?: boolean;
    focused: boolean;
    editor?: Snippet;
    onselect: () => void;
    ontoggle: () => void;
    onjump: (thread: Id) => void;
  } = $props();

  // Rendered markdown, keyed by version so edits re-render and nothing else does.
  let renderedKey = "";
  let rendered = "";
  const html = $derived.by(() => {
    track(rev);
    // (A reference is drawn as its entry is now: drawn again at any change to the log.)
    const key = `${entry.id}:${entry.versions}:${hasRefs(entry.text) ? rev : ""}`;
    if (key !== renderedKey) {
      rendered = renderMarkdown(withRefs(store.model, entry.text));
      renderedKey = key;
    }
    return rendered;
  });
  /** Its stance: the entry's, wherever it's shown (feel.ts). */
  const stance = $derived.by(() => {
    track(rev);
    return threadRow ? undefined : stanceOf(entry);
  });
  const alsoIn = $derived.by(() => {
    track(rev);
    if (threadRow) return [];
    return (
      [...entry.filings.keys()]
        // (An undone thread is deleted; a buffer is where it shows at Today, not a thread to name.)
        .filter((t) => t !== context && store.model.get(t)?.deleted !== true && !store.model.buffers.has(t))
        .map((t) => ({ id: t, title: titleOf(store.model.get(t)) }))
    );
  });
  /** Pinned in the thread it's shown under (pinmark.ts). */
  const pinned = $derived.by(() => {
    track(rev);
    return pinnedHere(store.model, entry.id, context, today);
  });
  /** A pin's own row names its thread (an overall pin says so), and so does a filter's row from
   *  elsewhere (with no thread: pinned overall, or in none). */
  const pinThread = $derived.by(() => {
    track(rev);
    if (!term && !named) return null;
    if (context) return { id: context, title: titleOf(store.model.get(context)) };
    return term || pinned ? { none: "overall", title: OVERALL } : { none: "no thread", title: "In no thread" };
  });
  /** Done that day, in the day's thread it's shown in. */
  const doneHere = (): boolean => {
    const day = context ? store.model.buffers.dayOf(context) : undefined;
    return !!day && doneOn(store.model, entry.id, day);
  };
  const meta = $derived.by(() => {
    track(rev);
    return {
      title: titleOf(entry),
      count: entry.members.size,
      activeAt: entry.activeAt,
      resolved: entry.state === "resolved" || entry.crossed === true || doneHere(),
      hasText: entry.text.trim() !== "",
      attachments: [...entry.attachments],
      edited: entry.versions > 1,
      via: entry.createdBy !== "you" ? entry.createdBy : null,
    };
  });

  /** The row's background: its stance's color here (red to green), else the plain selection. */
  /** In the log, the entry the pinned strip holds up: the strip's card is the strong one, so this
   *  row is plain (no stance tint) and says it's pinned (a pin's own row, `term`, keeps its tint). */
  const original = $derived(!!pinned && !term);
  const tint = $derived(stance ? stanceRow(stance, selected) : selected ? (focused ? "bg-muted" : "bg-muted/50") : "");
  const hasNotes = $derived(
    !!stance ||
      alsoIn.length > 0 ||
      !!meta.via ||
      meta.edited ||
      !!pinned ||
      !!pinThread ||
      ui.writing.includes(entry.id),
  );
  /** At the right: a pin's term. */
  const side = $derived(term ? [term] : []);
  const titleTone = $derived(meta.resolved ? "text-muted-foreground line-through" : "");

  // Long entries are capped (max-h-60) unless expanded; measure whether this one is cut off, now
  // (so following the tail scrolls past what it adds) and whenever its size changes. Text this
  // short can't reach the cap, so it isn't measured until it's laid out anyway.
  const mayOverflow = (text: string): boolean =>
    text.length > 160 || text.split("\n").length > 4 || text.includes("![");
  let proseEl = $state<HTMLDivElement>();
  let overflowing = $state(false);
  let long = $state(false);
  let hiddenLines = $state(0);
  $effect(() => {
    track(html, expanded);
    const el = proseEl;
    if (!el) return;
    const measure = () => {
      const lh = parseFloat(getComputedStyle(el).lineHeight) || 19.5;
      const cap = 240; // max-h-60
      long = el.scrollHeight > cap + 1;
      overflowing = !expanded && el.scrollHeight > el.clientHeight + 1;
      hiddenLines = Math.max(1, Math.round((el.scrollHeight - cap) / lh));
    };
    if (mayOverflow(entry.text)) measure(); // (short ones can't: the observer still checks)
    return onResize(el, measure);
  });

  const onclick = (e: MouseEvent): void => rowClick(e, onselect);
</script>

{#snippet prose()}
  {#if meta.hasText}
    <div
      bind:this={proseEl}
      use:linkIcons={html}
      class="prose-entry {!expanded ? 'max-h-60 overflow-hidden' : ''} {!expanded && overflowing
        ? '[mask-image:linear-gradient(to_bottom,black_70%,transparent)]'
        : ''}"
    >
      <!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitized by DOMPurify in md.ts -->
      {@html html}
    </div>
    {#if overflowing || (expanded && long)}
      <button
        class="mt-0.5 flex items-center gap-1 text-[0.625rem] text-muted-foreground hover:text-foreground"
        use:tally={"fold.toggle"}
        onclick={(e) => {
          e.stopPropagation();
          ontoggle();
        }}
      >
        {#if expanded}<ChevronUp class="size-3" />show less{:else}<ChevronDown class="size-3" />{hiddenLines} more line{hiddenLines ===
          1
            ? ""
            : "s"}{/if}
        <Keys keys={expanded ? "h" : "l"} class="h-3.5" />
      </button>
    {/if}
  {/if}
{/snippet}

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div
  data-entry={entry.id}
  class="group relative flex items-baseline gap-1.5 rounded-sm px-1.5 py-0.5 {tint} {original ? pinBorder(stance) : ''}"
  {onclick}
>
  {#if selected}
    <div
      class="absolute top-1 bottom-1 left-0 w-0.5 rounded-full {focused ? 'bg-primary' : 'bg-muted-foreground/40'}"
    ></div>
  {/if}
  <div class="min-w-0 flex-1" style:padding-left="{depth * 12}px">
    {#if threadRow && !editor}
      <div class="relative flex min-w-0 items-baseline gap-1">
        <ThreadTitle {entry} title={meta.title} {expanded} tone={titleTone} {ontoggle} {onjump} />
        {#if mirror.length}<Mirror others={mirror} {rev} />{/if}
        {#if inAreas.length}<AreaNames areas={inAreas} {rev} {onjump} />{/if}
        <span class="flex shrink-0 items-center gap-1 tabular-nums text-muted-foreground/70"
          ><Details list={side} strong={false} /><span class="rounded-sm bg-muted px-1" title="entries"
            >{meta.count}</span
          ><span title="last activity">{ago(meta.activeAt)}</span></span
        >
      </div>
    {:else if editor}
      {@render editor()}
    {:else}
      {@render prose()}
    {/if}
    <!-- A challenge being answered (X): its answer line, under it. -->
    {#if ui.answering === entry.id && hasKeys(pane)}<AnswerLine
        entry={entry.id}
        day={answerDay(store.model, entry.id, view.today)}
      />{/if}
    <Pictures attachments={meta.attachments} />
    {#if hasNotes}
      <div class="mt-0.5 flex flex-wrap items-center gap-1 text-[0.625rem] text-muted-foreground/70">
        {#if pinThread && "none" in pinThread}
          <span class="rounded-sm bg-muted px-1" title={pinThread.title}>{pinThread.none}</span>
        {:else if pinThread}
          {@const t = pinThread}
          <button
            class="max-w-40 truncate rounded-sm bg-muted px-1 font-body text-foreground/80 hover:bg-accent"
            title="{term ? 'Pinned' : 'Filed'} in {t.title}"
            use:tally={term ? "click.pin-thread" : "click.row-thread"}
            onclick={(e) => {
              e.stopPropagation();
              onjump(t.id);
            }}>{t.title}</button
          >
        {/if}
        {#if stance}
          <Badge class="h-4 rounded-sm px-1 tabular-nums {STANCE_TONE[stance]}">{stance}</Badge>
        {/if}
        {#if pinned}<PinMark {pinned} {original} />{/if}
        <WritingMark id={entry.id} />
        {#each alsoIn as t (t.id)}
          <Badge
            variant="outline"
            class="h-4 max-w-40 cursor-default rounded-sm px-1 hover:bg-muted"
            onclick={(e: MouseEvent) => {
              e.stopPropagation();
              used("click.also-in", "click");
              onjump(t.id);
            }}><span class="truncate font-body">{t.title}</span></Badge
          >
        {/each}
        {#if meta.via}<span class="italic">via {meta.via}</span>{/if}
        {#if meta.edited && !threadRow}<span>edited</span>{/if}
      </div>
    {/if}
  </div>
  {#if side.length && !threadRow}
    <span class="flex shrink-0 items-center gap-1 tabular-nums text-muted-foreground/70"
      ><Details list={side} strong={false} /></span
    >
  {:else if !threadRow && !editor && !timed}
    <!-- When it was written, on the selected row (or under the mouse), over the end of its first
         line. Opaque, in the row's own color, so the text runs under it. -->
    <span
      class="pointer-events-none absolute top-0.5 right-0 rounded-sm bg-sidebar {selected
        ? ''
        : 'hidden group-hover:block'}"
      ><span class="block rounded-sm px-1.5 tabular-nums text-muted-foreground/70 {tint}">{stamp(entry.createdAt)}</span
      ></span
    >
  {/if}
</div>
