<script lang="ts">
  // One row of the log: an entry, or a thread inside the one you're viewing (a fold you can
  // open in place with l / za, or go into with ↵). Rows nest by depth when folds are open. At
  // Today, a row about the day also shows how it's going: a circle (not for Also: nothing was
  // planned), details on the right, and under the title the day's aim and what was written. A
  // pin in the thread it's shown under has a pin (amber when due); a pin's own row (Pins due,
  // the pins view) names its thread and says its term on the right, and so does a filter's row
  // from another thread than the one on screen (its thread, or no thread, or overall). At Today,
  // a thread row shows the areas it's in, named (Recent), or where else it's filed (By area).
  import type { Snippet } from "svelte";
  import { stanceOf, titleOf, type Entry, type Id } from "$shared/model";
  import { pinnedHere } from "./pinmark";
  import { store } from "./store.svelte";
  import { renderMarkdown } from "./md";
  import { onResize } from "./resize";
  import type { Detail, RowPlan } from "./plantext";
  import { ago, stamp } from "./time";
  import { linkIcons } from "./linkicons";
  import { rowClick } from "./rowclick";
  import { track } from "./track";
  import { Badge } from "$lib/components/ui/badge";
  import { pinBorder, STANCE_TONE, stanceRow } from "./stance";
  import { tally } from "./tally";
  import { used } from "./usage";
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import ChevronUp from "@lucide/svelte/icons/chevron-up";
  import Circle from "@lucide/svelte/icons/circle";
  import CircleCheck from "@lucide/svelte/icons/circle-check";
  import CircleSlash from "@lucide/svelte/icons/circle-slash";
  import AreaNames from "./AreaNames.svelte";
  import PinMark from "./PinMark.svelte";
  import Details from "./Details.svelte";
  import PictureName from "./PictureName.svelte";
  import Pictures from "./Pictures.svelte";
  import { ui } from "./ui.svelte";
  import WritingMark from "./WritingMark.svelte";
  import DayLines from "./DayLines.svelte";
  import Mirror from "./Mirror.svelte";
  import Keys from "./Keys.svelte";

  const OVERALL = "Pinned overall, above any one thread";
  const {
    entry,
    rev,
    context,
    depth = 0,
    threadRow = false,
    standIn = false,
    expanded = false,
    plan,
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
    /** It stands in for something on Canvas (canvasview.ts): not an entry, so nothing of one's
     *  shows (how many are in it, its last activity, who wrote it), and it opens rather than goes in. */
    standIn?: boolean;
    expanded?: boolean;
    /** At Today, in the day's sections: how it's going. */
    plan?: RowPlan;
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
    const key = `${entry.id}:${entry.versions}`;
    if (key !== renderedKey) {
      rendered = renderMarkdown(entry.text);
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
    return [...entry.filings.keys()]
      .filter((t) => t !== context && store.model.get(t)?.deleted !== true) // (an undone thread is deleted)
      .map((t) => ({ id: t, title: titleOf(store.model.get(t)) }));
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
  const meta = $derived.by(() => {
    track(rev);
    return {
      title: titleOf(entry),
      count: entry.members.size,
      activeAt: entry.activeAt,
      resolved: entry.state === "resolved",
      hasText: entry.text.trim() !== "",
      attachments: [...entry.attachments],
      edited: entry.versions > 1,
      via: entry.createdBy !== "you" && !standIn ? entry.createdBy : null,
    };
  });

  /** No words, only pictures: in the Plan, a small picture and its name (PictureName.svelte). */
  const pictured = $derived(!meta.hasText && meta.attachments.length > 0);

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
  /** At the right: how the day's going, or a pin's term. */
  const side = $derived(plan?.details ?? (term ? [term] : []));
  const done = $derived(plan?.outcome === "done");
  const PlanIcon = $derived(done ? CircleCheck : plan?.outcome === "skipped" ? CircleSlash : Circle);
  const titleTone = $derived(
    meta.resolved ? "text-muted-foreground line-through" : done ? "text-muted-foreground" : "",
  );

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
  <div class="min-w-0 flex-1" style:padding-left="{(depth + (plan?.alongside ? 1 : 0)) * 12}px">
    {#if threadRow && !editor}
      <div class="relative flex min-w-0 items-baseline gap-1">
        <button
          class="flex w-3 shrink-0 justify-center self-center text-muted-foreground hover:text-foreground"
          title="l / h to open and fold"
          use:tally={"fold.toggle"}
          onclick={(e) => {
            e.stopPropagation();
            ontoggle();
          }}
          >{#if expanded}<ChevronDown class="size-3" />{:else}<ChevronRight class="size-3" />{/if}</button
        >
        {#if plan && !plan.unplanned}<PlanIcon class="size-3 shrink-0 self-center text-muted-foreground" />{/if}
        <button
          class="min-w-0 flex-1 truncate text-left font-medium hover:underline {titleTone}"
          title="Enter to go in"
          use:tally={["row.enter", "dblclick"]}
          ondblclick={(e) => {
            e.stopPropagation();
            if (standIn) ontoggle();
            else onjump(entry.id);
          }}>{meta.title}</button
        >
        {#if mirror.length}<Mirror others={mirror} {rev} />{/if}
        {#if inAreas.length}<AreaNames areas={inAreas} {rev} {onjump} />{/if}
        <span class="flex shrink-0 items-center gap-1 tabular-nums text-muted-foreground/70"
          ><Details list={side} strong={!!plan} />{#if !standIn}<span class="rounded-sm bg-muted px-1" title="entries"
              >{meta.count}</span
            ><span title="last activity">{ago(meta.activeAt)}</span>{/if}</span
        >
      </div>
    {:else if editor}
      {@render editor()}
    {:else if plan && !plan.unplanned}
      <div class="flex items-start gap-1 {done ? 'text-muted-foreground' : ''}">
        <PlanIcon class="mt-1 size-3 shrink-0 text-muted-foreground" />
        <div class="min-w-0 flex-1">
          {#if pictured}<PictureName attachments={meta.attachments} name={meta.title} />{:else}{@render prose()}{/if}
        </div>
      </div>
    {:else}
      {@render prose()}
    {/if}
    <!-- Under the title, past the chevron or circle in front of it. -->
    {#if plan && !editor}<div class="pl-4"><DayLines {plan} /></div>{/if}
    {#if !(plan && pictured)}<Pictures attachments={meta.attachments} />{/if}
    {#if hasNotes}
      <div class="mt-0.5 flex flex-wrap items-center gap-1 text-[0.625rem] text-muted-foreground/70">
        {#if pinThread && "none" in pinThread}
          <span class="rounded-sm bg-muted px-1" title={pinThread.title}>{pinThread.none}</span>
        {:else if pinThread}
          {@const t = pinThread}
          <button
            class="max-w-40 truncate rounded-sm bg-muted px-1 text-foreground/80 hover:bg-accent"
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
            }}><span class="truncate">{t.title}</span></Badge
          >
        {/each}
        {#if meta.via}<span class="italic">via {meta.via}</span>{/if}
        {#if meta.edited && !threadRow}<span>edited</span>{/if}
      </div>
    {/if}
  </div>
  {#if side.length && !threadRow}
    <span class="flex shrink-0 items-center gap-1 tabular-nums text-muted-foreground/70"
      ><Details list={side} strong={!!plan} /></span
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
