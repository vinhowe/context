<script lang="ts">
  // One row of the log: an entry, or a thread inside the one you're viewing (a fold you can
  // open in place with l / za, or go into with ↵). Rows nest by depth when folds are open. A line
  // done in the day's thread it's shown in reads as closed, as a crossed-off one does (daythreads.ts
  // in shared), and a challenge being answered has its answer line under it. A pin in the thread
  // it's shown under has a pin (amber when due); a pin's own row (the pins view) names its thread
  // and says its term on the right, and so does a filter's row
  // from another thread than the one on screen (its thread, or no thread, or overall). At Today,
  // a thread row shows the areas it's in, named (Recent), or where else it's filed (By area).
  import { Copy } from "@context/dev-review";
  import { copyPlain } from "./copy";
  import { nameFontOf } from "./namefont";
  import type { Snippet } from "svelte";
  import { bodyOf, stanceOf, titleOf, type Entry, type Id } from "$shared/model";
  import { lineIsName } from "$shared/titles";
  import { pinnedHere } from "./pinmark";
  import { store } from "./store.svelte";
  import { renderMarkdown } from "./md";
  import { hasRefs, withRefs } from "./refchips";
  import { onResize } from "./resize";
  import type { Detail } from "./plantext";
  import { answerDay, doneOn } from "$shared/daythreads";
  import { linkIcons } from "./linkicons";
  import { rowClick } from "./rowclick";
  import { track } from "./track";
  import { Badge } from "@context/ui";
  import { bulletMark } from "./rowmark";
  import { pinBorder, rowTint, STANCE_TONE } from "./stance";
  import { tally } from "./tally";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import ChevronUp from "@lucide/svelte/icons/chevron-up";
  import AreaNames from "./AreaNames.svelte";
  import { otherParentsOf, type CrossPostState } from "./crossposts";
  import CrossPosts from "./CrossPosts.svelte";
  import PinMark from "./PinMark.svelte";
  import Details from "./Details.svelte";
  import Pictures from "./Pictures.svelte";
  import { ui } from "./ui.svelte";
  import { hasKeys, thisPane } from "./panes.svelte";
  import AgentMark from "./AgentMark.svelte";
  import WritingMark from "./WritingMark.svelte";
  import AnswerLine from "./AnswerLine.svelte";
  import Mirror from "./Mirror.svelte";
  import Bullet from "./Bullet.svelte";
  import GutterRow from "./GutterRow.svelte";
  import Keys from "./Keys.svelte";

  const pane = thisPane();
  const { view } = pane;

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
    crossPost,
    today,
    selected,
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
    /** Coalesced cross-post header/indent computed across adjacent rows (Outline.svelte). */
    crossPost?: CrossPostState;
    /** The day it is (a pin is due from the end of its term). */
    today: string;
    selected: boolean;
    focused: boolean;
    editor?: Snippet;
    onselect: () => void;
    ontoggle: () => void;
    onjump: (thread: Id, entry?: Id) => void;
  } = $props();

  /** A named thread's row: its name, in sans (namefont.ts), then its notes, prose. */
  const nameLed = $derived.by(() => {
    track(rev);
    return threadRow && lineIsName(entry);
  });
  // Rendered markdown, keyed by version so edits re-render and nothing else does.
  let renderedKey = "";
  let rendered = "";
  const html = $derived.by(() => {
    track(rev);
    // (A reference is drawn as its entry is now: drawn again at any change to the log.)
    const key = `${entry.id}:${entry.versions}:${nameLed ? "named" : ""}:${hasRefs(entry.text) ? rev : ""}`;
    if (key !== renderedKey) {
      rendered = renderMarkdown(withRefs(store.model, nameLed ? bodyOf(entry) : entry.text));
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
    if (crossPost) return crossPost.header;
    track(rev);
    if (threadRow) return [];
    return otherParentsOf(store.model, entry, context).map((t) => ({ id: t.id, title: titleOf(t) }));
  });
  const crossPostIndented = $derived(crossPost ? crossPost.indented : alsoIn.length > 0);
  const crossPostSelected = $derived(crossPost ? crossPost.headerSelected : selected);
  const crossPostJumpEntry = $derived(crossPost?.jumpEntry ?? entry.id);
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
    return term || pinned
      ? { none: "overall" as const, title: copyPlain("sidebar.entry.pinned_overall_title") }
      : { none: "no_thread" as const, title: copyPlain("sidebar.entry.no_thread_title") };
  });
  /** Done that day, in the day's thread it's shown in. */
  const doneHere = (): boolean => {
    const day = context ? store.model.buffers.dayOf(context) : undefined;
    return !!day && doneOn(store.model, entry.id, day);
  };
  const meta = $derived.by(() => {
    track(rev);
    return {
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
  const tint = $derived(rowTint(stance, selected, focused));
  const hasAgent = $derived.by(() => {
    track(rev);
    return store.model.agents.has(entry.id);
  });
  const hasNotes = $derived(
    !!stance ||
      !!meta.via ||
      meta.edited ||
      !!pinned ||
      !!pinThread ||
      hasAgent ||
      ui.writing.includes(entry.id) ||
      mirror.length > 0 ||
      inAreas.length > 0,
  );
  /** Cross-posts show above as a separate parent line, so the entry sits a level under them. */
  const rowDepth = $derived(depth + (crossPostIndented ? 1 : 0));
  const rowClass = $derived(
    `group relative flex items-baseline gap-1.5 rounded-sm py-0.5 pr-1.5 pl-0.5 ${tint} ${
      original ? pinBorder(stance) : ""
    }`,
  );
  /** At the right: a pin's term. */
  const side = $derived(term ? [term] : []);
  const titleTone = $derived(meta.resolved ? "text-muted-foreground line-through" : "");

  // Long entries are capped (max-h-60) unless expanded; measure whether this one is cut off, now
  // (so following the tail scrolls past what it adds) and whenever its size changes. Text this
  // short can't reach the cap, so it isn't measured until it's laid out anyway.
  /** Shown in full (l on a long entry). A thread's `expanded` is its fold, so its text stays capped:
   *  its more lines are inside it (↵). */
  const whole = $derived(expanded && !threadRow);
  const mayOverflow = (text: string): boolean =>
    text.length > 160 || text.split("\n").length > 4 || text.includes("![");
  let proseEl = $state<HTMLDivElement>();
  let overflowing = $state(false);
  let long = $state(false);
  let hiddenLines = $state(0);
  $effect(() => {
    track(html, whole);
    const el = proseEl;
    if (!el) return;
    const measure = () => {
      const lh = parseFloat(getComputedStyle(el).lineHeight) || 19.5;
      const cap = 240; // max-h-60
      long = el.scrollHeight > cap + 1;
      overflowing = !whole && el.scrollHeight > el.clientHeight + 1;
      hiddenLines = Math.max(1, Math.round((el.scrollHeight - cap) / lh));
    };
    if (mayOverflow(entry.text)) measure(); // (short ones can't: the observer still checks)
    return onResize(el, measure);
  });

  const onclick = (e: MouseEvent): void => rowClick(e, onselect);
</script>

{#snippet prose()}
  {#if nameLed}<div data-name class="font-plain break-words {titleTone}">{entry.title}</div>{/if}
  {#if meta.hasText && (!nameLed || html)}
    <div
      bind:this={proseEl}
      use:linkIcons={html}
      class="prose-entry {threadRow ? titleTone : ''} {!whole ? 'max-h-60 overflow-hidden' : ''} {!whole && overflowing
        ? '[mask-image:linear-gradient(to_bottom,black_70%,transparent)]'
        : ''}"
    >
      <!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitized by DOMPurify in md.ts -->
      {@html html}
    </div>
    {#if overflowing || (whole && long)}
      <button
        type="button"
        class="mt-0.5 flex items-center gap-1 text-[0.625rem] text-muted-foreground hover:text-foreground"
        use:tally={"fold.toggle"}
        onclick={(e) => {
          e.stopPropagation();
          if (threadRow) onjump(entry.id);
          else ontoggle();
        }}
      >
        {#if whole}<ChevronUp class="size-3" /><Copy id="sidebar.entry.show_less" />{:else}<ChevronDown
            class="size-3"
          /><Copy
            id="sidebar.entry.more_lines"
            variant={hiddenLines === 1 ? "one" : "many"}
            params={{ count: hiddenLines }}
          />{/if}
        <Keys keys={threadRow ? "↵" : whole ? "h" : "l"} class="h-3.5" />
      </button>
    {/if}
  {/if}
{/snippet}

{#snippet rowBody()}
  <GutterRow depth={rowDepth}>
    {#snippet mark()}
      <Bullet
        plain={nameLed}
        folded={threadRow && !expanded && entry.members.size > 0}
        mark={bulletMark(selected, focused)}
        ontoggle={threadRow ? ontoggle : undefined}
      />
    {/snippet}
    {#if editor}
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
        {#if mirror.length}<Mirror others={mirror} {rev} />{/if}
        {#if inAreas.length}<AreaNames areas={inAreas} {rev} {onjump} />{/if}
        {#if pinThread && "none" in pinThread}
          <span class="rounded-sm bg-muted px-1" title={pinThread.title}>
            <Copy id="sidebar.entry.pin_none" variant={pinThread.none} />
          </span>
        {:else if pinThread}
          {@const t = pinThread}
          <button
            type="button"
            class="max-w-40 truncate rounded-sm bg-muted px-1 {nameFontOf(t.id)} text-foreground/80 hover:bg-accent"
            title={copyPlain("sidebar.entry.in_thread_title", { title: t.title }, term ? "pinned" : "filed")}
            use:tally={term ? "click.pin-thread" : "click.row-thread"}
            onclick={(e) => {
              e.stopPropagation();
              onjump(t.id);
            }}
          >
            {t.title}
          </button>
        {/if}
        {#if stance}
          <Badge class="h-4 rounded-sm px-1 tabular-nums {STANCE_TONE[stance]}">{stance}</Badge>
        {/if}
        {#if pinned}<PinMark {pinned} {original} />{/if}
        <AgentMark id={entry.id} />
        <WritingMark id={entry.id} />
        {#if meta.via}<span class="italic"><Copy id="sidebar.entry.via" params={{ actor: meta.via }} /></span>{/if}
        {#if meta.edited && !threadRow}<span><Copy id="sidebar.entry.edited" /></span>{/if}
      </div>
    {/if}
  </GutterRow>
  {#if side.length}
    <span class="flex shrink-0 items-center gap-1 tabular-nums text-muted-foreground/70">
      <Details list={side} strong={false} />
    </span>
  {/if}
{/snippet}

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions (keyboard selection is handled at the vim outliner root) -->
<div
  data-entry={entry.id}
  data-selected={selected || undefined}
  {onclick}
  ondblclick={threadRow ? () => onjump(entry.id) : undefined}
>
  {#if alsoIn.length}<CrossPosts
      threads={alsoIn}
      {depth}
      selected={crossPostSelected}
      onjump={(t: Id) => onjump(t, crossPostJumpEntry)}
    />{/if}
  <div class={rowClass}>
    {@render rowBody()}
  </div>
</div>
