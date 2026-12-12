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
  import { segmentLabel } from "./outlinepath";
  import { onResize } from "./resize";
  import type { Detail } from "./plantext";
  import { answerDay, doneOn } from "$shared/daythreads";
  import { linkIcons } from "./linkicons";
  import { rowClick } from "./rowclick";
  import { track } from "./track";
  import { Badge, Icon, Tooltip } from "@context/ui";
  import { bulletMark } from "./rowmark";
  import { pinBorder, rowTint, STANCE_TONE } from "./stance";
  import { tally } from "./tally";
  import AreaNames from "./AreaNames.svelte";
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
    privateRow = false,
    directory = false,
    expanded = false,
    term,
    named = false,
    inAreas = [],
    mirror = [],
    trail = [],
    count,
    today,
    selected,
    focused,
    visual = false,
    radius = "rounded-control",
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
    privateRow?: boolean;
    /** True in thread-index directory sections (`Recent` / `By area`) rather than outline bullets. */
    directory?: boolean;
    expanded?: boolean;
    /** A pin's own row: its term (the thread it's pinned in is `context`). */
    term?: Detail;
    /** It names its thread (a filter's row, from elsewhere than the thread on screen). */
    named?: boolean;
    /** At Today, the areas it's in (Recent), and where else it's filed (By area). */
    inAreas?: readonly Id[];
    mirror?: readonly Id[];
    /** Ancestor trail (`Parent / sub`) shown muted ahead of the name in flat thread rankings. */
    trail?: readonly Entry[];
    /** Direct live entry count pill shown on the right in flat thread rankings (`Largest`). */
    count?: number;
    /** The day it is (a pin is due from the end of its term). */
    today: string;
    selected: boolean;
    focused: boolean;
    visual?: boolean;
    radius?: string;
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
    // (A reference is drawn as its entry is now: drawn again at any change to the log or privacy mask.)
    const peeking = privateRow && expanded;
    const hidden = peeking ? undefined : view.hidden;
    const key = `${entry.id}:${entry.versions}:${nameLed ? "named" : ""}:${hasRefs(entry.text) ? `${rev}:${context ?? ""}:${hidden?.size ?? -1}` : ""}`;
    if (key !== renderedKey) {
      rendered = renderMarkdown(withRefs(store.model, nameLed ? bodyOf(entry) : entry.text, context, hidden));
      renderedKey = key;
    }
    return rendered;
  });
  /** Its stance: shown on all outline bullets (including parents with children), hidden only in
   *  thread-directory index views (`Recent` / `By area`). */
  const stance = $derived.by(() => {
    track(rev);
    return directory ? undefined : stanceOf(entry);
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
    };
  });

  /** The row's background: its stance's color here (red to green), else the plain selection. */
  /** In the log, the entry the pinned strip holds up: the strip's card is the strong one, so this
   *  row is plain (no stance tint) and says it's pinned (a pin's own row, `term`, keeps its tint). */
  const original = $derived(!!pinned && !term);
  const tint = $derived(rowTint(stance, selected, focused, visual));
  const hasAgent = $derived.by(() => {
    track(rev);
    return store.model.agents.has(entry.id);
  });
  const hasNotes = $derived(
    !!stance ||
      !!pinned ||
      !!pinThread ||
      hasAgent ||
      ui.writing.includes(entry.id) ||
      mirror.length > 0 ||
      inAreas.length > 0 ||
      (!nameLed && trail.length > 0),
  );
  const rowClass = $derived(
    `group relative flex items-baseline gap-1.5 ${radius} px-1.5 py-0.5 ${tint} ${original ? pinBorder(stance) : ""}`,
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
      const lh = parseFloat(getComputedStyle(el).lineHeight) || 18.85;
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

{#snippet bodyProse()}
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
        class="mt-0.5 flex items-center gap-1 text-3xs text-muted-foreground hover:text-foreground"
        use:tally={"fold.toggle"}
        onclick={(e) => {
          e.stopPropagation();
          if (threadRow) onjump(entry.id);
          else ontoggle();
        }}
      >
        {#if whole}<Icon name="chevron-up" class="size-3" /><Copy id="sidebar.entry.show_less" />{:else}<Icon
            name="chevron-down"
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

{#snippet namedTitle()}
  <span data-name class="font-sans font-medium tracking-tight break-words {titleTone}">
    {#if trail.length}<span class="font-normal text-muted-foreground/75">
        {`${trail.map(segmentLabel).join(" / ")} / `}
      </span>{/if}{entry.title}
  </span>
{/snippet}

{#snippet foldedCount()}
  {#if count === undefined && threadRow && !expanded && entry.members.size > 0}
    <span class="font-sans text-3xs font-normal tabular-nums text-muted-foreground/70">{entry.members.size}</span>
  {/if}
{/snippet}

{#snippet rowExtras()}
  <!-- A challenge being answered (X): its answer line, under it. -->
  {#if ui.answering === entry.id && hasKeys(pane)}<AnswerLine
      entry={entry.id}
      day={answerDay(store.model, entry.id, view.today)}
    />{/if}
  <Pictures attachments={meta.attachments} />
  {#if hasNotes}
    <div class="mt-0.5 flex flex-wrap items-center gap-1 text-3xs text-muted-foreground/70">
      {#if mirror.length}<Mirror others={mirror} {rev} />{/if}
      {#if inAreas.length}<AreaNames areas={inAreas} {rev} {onjump} />{/if}
      {#if !nameLed && trail.length}
        <span class="max-w-[55%] truncate text-3xs text-muted-foreground/70">
          {trail.map(segmentLabel).join(" / ")}
        </span>
      {/if}
      {#if pinThread && "none" in pinThread}
        <Tooltip label={pinThread.title} side="top">
          <span class="rounded-sm bg-muted px-1">
            <Copy id="sidebar.entry.pin_none" variant={pinThread.none} />
          </span>
        </Tooltip>
      {:else if pinThread}
        {@const t = pinThread}
        {@const threadLabel = copyPlain("sidebar.entry.in_thread_title", { title: t.title }, term ? "pinned" : "filed")}
        <Tooltip label={threadLabel} side="top">
          <button
            type="button"
            class="max-w-40 truncate rounded-sm bg-muted px-1 {nameFontOf(t.id)} text-foreground/80 hover:bg-accent"
            aria-label={threadLabel}
            use:tally={term ? "click.pin-thread" : "click.row-thread"}
            onclick={(e) => {
              e.stopPropagation();
              onjump(t.id);
            }}
          >
            {t.title}
          </button>
        </Tooltip>
      {/if}
      {#if stance}
        <Badge size="xs" class="tabular-nums {STANCE_TONE[stance]}">{stance}</Badge>
      {/if}
      {#if pinned}<PinMark {pinned} {original} />{/if}
      <AgentMark id={entry.id} />
      <WritingMark id={entry.id} />
    </div>
  {/if}
{/snippet}

{#snippet rowBody()}
  <GutterRow
    {depth}
    {selected}
    capsule={nameLed && !editor ? namedTitle : undefined}
    trailing={nameLed && !editor ? foldedCount : undefined}
  >
    {#snippet mark()}
      <Bullet
        plain={nameLed}
        {visual}
        folded={threadRow && !expanded && entry.members.size > 0}
        mark={bulletMark(selected, focused)}
        ontoggle={threadRow ? ontoggle : undefined}
      />
    {/snippet}
    {#if editor}
      {@render editor()}
    {:else}
      {@render bodyProse()}
    {/if}
    {@render rowExtras()}
  </GutterRow>
  {#if count !== undefined}
    <Tooltip label={copyPlain("sidebar.switcher.entries_title")} side="top">
      <span class="shrink-0 rounded-sm bg-muted px-1 font-sans text-3xs tabular-nums text-muted-foreground">
        {count}
      </span>
    </Tooltip>
  {:else if side.length}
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
  <div class={rowClass}>
    {@render rowBody()}
  </div>
</div>
