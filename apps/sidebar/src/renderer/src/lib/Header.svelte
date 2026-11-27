<script lang="ts">
  // Where you are: in a thread, the threads it's in first (as an outliner's path; `_` goes up),
  // then its name, small, if it has one (a day's, week's or month's is its period's, not to be
  // edited, so drawn quiet: docs/outliner.md), and how today sees it; its text, below, is what
  // it's about (ThreadNotes.svelte). Or at Today, the day's thread, or its name until it's made
  // (docs/day-threads.md), or the pins, threads or log view. Names wrap.
  import { nameFontOf } from "./namefont";
  import { pinCount } from "./pinview";
  import { bufferName } from "$shared/buffers";
  import { dayTitle } from "./plantext";
  import { hasKeys, panes, thisPane } from "./panes.svelte";
  import { tally } from "./tally";
  import { switchTo } from "./view.svelte";
  import Keys from "./Keys.svelte";
  import PinnedStrip from "./PinnedStrip.svelte";
  import SectionChips from "./SectionChips.svelte";
  import { store } from "./store.svelte";
  import { track } from "./track";
  import EyeOff from "@lucide/svelte/icons/eye-off";
  import ArrowUpDown from "@lucide/svelte/icons/arrow-up-down";
  import ViewName from "./ViewName.svelte";

  const pane = thisPane();
  const { view } = pane;
  /** Several panes: a pane without the keyboard has its name dimmed. */
  const many = $derived(panes.list.length > 1);
  const here = $derived(hasKeys(pane));

  const threadCount = $derived(view.topThreads.length);
  /** Its name: one said, a period's (quiet), or none (its text says what it is). */
  const name = $derived.by(() => {
    track(store.rev);
    const c = view.current;
    return c?.title ? { text: c.title, derived: store.model.buffers.has(c.id) } : null;
  });
  /** The thread on screen is in your order (threadorder.ts), not as written. */
  const ordered = $derived.by(() => {
    track(store.rev);
    return !!view.current && !!store.model.orders.of(view.current.id);
  });
</script>

<header class="shrink-0 px-2 pt-1.5 pb-1">
  {#if view.parents.length}
    <div class="mb-0.5 flex min-w-0 flex-wrap items-center gap-1 text-[0.625rem] text-muted-foreground">
      <span class="shrink-0 text-muted-foreground/70">in</span>
      {#each view.parents as p (p.id)}
        <button
          class="min-w-0 truncate rounded-sm bg-muted/60 px-1 {nameFontOf(p.id)} hover:bg-muted hover:text-foreground"
          use:tally={"click.parent"}
          onclick={() => switchTo(p.id)}
        >
          {p.title}
        </button>
      {/each}
      <Keys keys="_" class="h-3.5 shrink-0" />
    </div>
  {/if}
  <div class="flex items-start gap-1.5">
    {#if view.head}
      <h1
        class="min-w-0 flex-1 font-plain font-semibold break-words {(many && !here) || name?.derived
          ? 'text-muted-foreground'
          : 'text-foreground'}"
      >
        {name?.text ?? ""}
      </h1>
      {#if view.head.state === "resolved"}
        <span class="mt-0.5 text-[0.625rem] text-muted-foreground">
          {view.head.outcome === "done" ? "finished" : "let go"}
        </span>
      {/if}
      {#if view.secret}
        <span
          class="mt-0.5 flex shrink-0 items-center gap-0.5 rounded-sm bg-muted px-1 text-[0.625rem] text-muted-foreground"
          title="Out of sight from everywhere else, and out of screenshots while you're here (:private to change)"
        >
          <EyeOff class="size-3" />private
        </span>
      {/if}
      {#if ordered}
        <span
          class="mt-0.5 flex shrink-0 items-center gap-0.5 rounded-sm bg-muted px-1 text-[0.625rem] whitespace-nowrap text-muted-foreground"
          title="In your order (J K move an entry), not as written: :bytime puts it back"
        >
          <ArrowUpDown class="size-3" />your order
        </span>
      {/if}
      {#if view.chip}
        <span
          class="mt-0.5 flex shrink-0 items-center gap-0.5 rounded-sm bg-muted px-1 text-[0.625rem] whitespace-nowrap tabular-nums {view
            .chip.warn
            ? 'text-amber-600 dark:text-amber-400'
            : 'text-muted-foreground'}"
        >
          {view.chip.text}
        </span>
      {/if}
    {:else if view.pins}
      <ViewName name="Pins" detail={pinCount(view.pinGroups)} />
    {:else if view.threadsView}
      <ViewName
        name="Threads"
        detail="{threadCount} thread{threadCount === 1 ? '' : 's'}{view.unfiledCount
          ? `, ${view.unfiledCount} in no thread`
          : ''}"
      />
    {:else if view.over === "log"}
      <ViewName name="Log" detail={dayTitle(view.date, view.today)} plain />
    {:else if view.atGlance}
      <ViewName name="Glance" kept />
    {:else}
      <!-- (The day's, week's or month's thread, not made yet: its name, and the first thing written makes it.) -->
      <h1
        class="min-w-0 flex-1 font-plain font-semibold break-words {many && !here
          ? 'text-muted-foreground'
          : 'text-foreground'}"
      >
        {bufferName(view.span, view.date)}
      </h1>
    {/if}
  </div>
  {#if view.over}<SectionChips />{/if}
</header>

<PinnedStrip />
