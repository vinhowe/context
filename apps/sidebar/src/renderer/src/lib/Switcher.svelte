<script lang="ts">
  // The thread finder, and the ⌥Tab switcher (no input there: releasing ⌥ switches). What it
  // lists and what picking does come from a picker (pickers.ts).
  import { onMount, tick, untrack } from "svelte";
  import { CHILD_BIAS } from "./kin";
  import { view } from "./view.svelte";
  import { titleOf, type Entry, type Id } from "$shared/model";
  import { exactMatch, fuzzyRank, fuzzyScore } from "$shared/fuzzy";
  import { homeOf, nameKey, sharedNames } from "$shared/names";
  import { store } from "./store.svelte";
  import { listStep } from "./keys";
  import type { Picker } from "./pickers";
  import { ago } from "./time";
  import { track } from "./track";
  import Keys from "./Keys.svelte";
  import Plus from "@lucide/svelte/icons/plus";
  import X from "@lucide/svelte/icons/x";
  import CircleDashed from "@lucide/svelte/icons/circle-dashed";
  import CircleDot from "@lucide/svelte/icons/circle-dot";
  import { planningOf } from "./openkeys";

  const {
    picker,
    cycle,
    currentId,
    now,
    tags,
    onclose,
  }: {
    picker: Picker;
    /** ⌥Tab: the row main has walked to. */
    cycle?: number;
    currentId?: Id;
    now: number;
    /** A word on some threads: "today" (on today's plan), "until Fri" (put off). */
    tags?: Map<Id, string>;
    onclose: () => void;
  } = $props();

  /** Names two threads listed share: each says where it lives (the row says when it was active). */
  const twins = $derived(sharedNames([...picker.items, ...(picker.exactOnly ?? [])]));
  /** Where a thread lives, if another listed shares its name. */
  function homeIfTwin(e: Entry): string | undefined {
    const home = twins.has(nameKey(titleOf(e))) ? homeOf(store.model, e) : undefined;
    return home && titleOf(home);
  }

  let query = $state(untrack(() => picker.query ?? ""));
  let input = $state<HTMLInputElement>();
  let list = $state<HTMLDivElement>();

  type Row = { kind: "thread"; entry: Entry } | { kind: "create"; name: string } | { kind: "none"; count: number };

  /** Resolved threads rank below live ones that match as well, and weak matches drop out. */
  // Finished threads sink; threads inside the one you're in rise (kin.ts).
  const sink = (e: Entry): number => (e.state === "resolved" ? -6 : 0) + (view.children.has(e.id) ? CHILD_BIAS : 0);

  function withCreate(out: Row[], q: string): Row[] {
    // A sub-thread is usually new: offer creating it first, existing threads after.
    if (picker.createFirst) return [{ kind: "create", name: q }, ...out];
    const taken = exactMatch(q, [...picker.items, ...(picker.exactOnly ?? [])], titleOf);
    if (picker.createLabel && !taken) return [...out, { kind: "create", name: q }];
    return out;
  }

  const rows = $derived.by((): Row[] => {
    const q = query.trim();
    const secret = q ? exactMatch(q, picker.exactOnly ?? [], titleOf) : undefined;
    const ranked = q ? fuzzyRank(q, picker.items, titleOf, sink) : picker.items;
    const threads: Row[] = (secret ? [secret, ...ranked] : ranked).map((entry) => ({ kind: "thread", entry }));
    const out = q ? withCreate(threads, q) : threads;
    const none = picker.noThread;
    return none && (!q || fuzzyScore(q, "no thread") > 0) ? [{ kind: "none", count: none.count }, ...out] : out;
  });

  /** Empty query: the first thread, or like ⌘Tab, the one behind the current thread. */
  function startRow(): number {
    if (query.trim()) return 0;
    const i = rows.findIndex((r) => r.kind === "thread");
    const first = rows[i];
    const behind =
      picker.startBehind && first?.kind === "thread" && first.entry.id === currentId && rows.length > i + 1;
    return behind ? i + 1 : Math.max(i, 0);
  }

  // Keys move it; a new query or a change to the list starts it over.
  let sel = $derived(startRow());
  const active = $derived(cycle ?? sel);

  // A long list renders its rows from the top as far as you've scrolled or walked (and a little
  // past), with the rest as space of their height: opening the finder over hundreds of threads
  // costs what opening it over a few dozen does.
  const AHEAD = 40;
  let reach = $state(AHEAD);
  let rowHeight = $state(23.5);
  const shown = $derived(rows.length > AHEAD ? rows.slice(0, Math.max(reach, active + AHEAD)) : rows);
  function onscroll(): void {
    if (!list) return;
    reach = Math.max(reach, Math.ceil((list.scrollTop + list.clientHeight) / rowHeight) + AHEAD);
  }

  $effect(() => {
    track(active);
    void tick().then(() => list?.querySelector(`[data-row="${active}"]`)?.scrollIntoView({ block: "nearest" }));
  });

  function choose(i: number): void {
    const row = rows[i];
    if (row?.kind === "create") void picker.create(row.name);
    else if (row?.kind === "none") picker.noThread?.choose();
    else if (row) void picker.choose(row.entry.id);
  }

  /** ↵ picks the highlighted row; ⇧↵ or ⌘↵ (or ↵ with nothing listed) makes the query a thread. */
  function enter(create: boolean): void {
    const q = query.trim();
    if (q && (create || !rows.length)) void picker.create(q);
    else if (rows.length) choose(sel);
  }

  /** ⌥↵: the picker's other action, on the highlighted row. */
  function alt(): void {
    const row = rows[sel];
    if (row?.kind === "thread") void picker.alt?.run(row.entry.id);
  }

  /** ⌘⌫: the picker's leaving out, on the highlighted row (it goes from the list). */
  function drop(e: KeyboardEvent): boolean {
    const row = rows[sel];
    if (!(e.metaKey && e.key === "Backspace" && picker.drop && row?.kind === "thread")) return false;
    e.preventDefault();
    void picker.drop.run(row.entry.id);
    return true;
  }

  /** What ↵ does, with what's held: ⌥ the other action, ⇧ or ⌘ make a thread. */
  function onEnter(e: KeyboardEvent): void {
    if (e.altKey && picker.alt) alt();
    else enter(e.metaKey || e.shiftKey);
  }

  function onkeydown(e: KeyboardEvent): void {
    e.stopPropagation();
    const step = listStep(e);
    if (drop(e)) return;
    if (step) {
      e.preventDefault();
      const n = rows.length;
      if (n) sel = (sel + step + n) % n;
    } else if (e.key === "Enter") {
      e.preventDefault();
      onEnter(e);
    } else if (e.key === "Escape" || (e.ctrlKey && e.key === "c")) {
      e.preventDefault();
      onclose();
    }
  }

  onMount(() => {
    input?.focus();
    // (Rows are one line each: the first says how tall the rest are.)
    if (rows.length > AHEAD) rowHeight = list?.querySelector("[data-row]")?.getBoundingClientRect().height ?? rowHeight;
  });
</script>

{#snippet thread(e: Entry)}
  {#if planningOf(e) === "out"}<span class="flex shrink-0 text-muted-foreground/60" title="Not for planning"
      ><CircleDashed class="size-3" /></span
    >{:else if planningOf(e) === "for"}<span class="flex shrink-0 text-sky-600 dark:text-sky-400" title="For planning"
      ><CircleDot class="size-3" /></span
    >{/if}
  <span
    class="min-w-0 flex-1 truncate {e.state === 'resolved'
      ? 'text-muted-foreground/70 line-through decoration-muted-foreground/40'
      : ''}">{titleOf(e)}</span
  >
  {@const home = homeIfTwin(e)}
  {#if home}<span class="max-w-[35%] shrink-0 truncate text-[0.625rem] text-muted-foreground/70">in {home}</span>{/if}
  {#if tags?.has(e.id)}<span class="shrink-0 text-[0.625rem] text-muted-foreground/70">{tags.get(e.id)}</span>{/if}
  {#if e.id === currentId}<span class="text-[0.625rem] text-primary">current</span>{/if}
  {#if picker.marked?.has(e.id)}<span class="flex shrink-0 items-center gap-0.5 text-[0.625rem] text-muted-foreground"
      ><X class="size-3" />remove</span
    >{/if}
  {#if picker.detail?.has(e.id)}
    <span class="max-w-[60%] shrink-0 truncate text-muted-foreground/70">{picker.detail.get(e.id)}</span>
  {:else}
    <span class="flex shrink-0 items-center gap-1 tabular-nums text-muted-foreground/70"
      ><span class="rounded-sm bg-muted px-1" title="entries">{e.members.size}</span>{ago(e.activeAt, now)}</span
    >
  {/if}
{/snippet}

<div
  class="flex max-h-full flex-col overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground shadow-lg"
>
  {#if cycle !== undefined}
    <div class="flex items-center gap-1 border-b border-border px-2 py-1 text-[0.625rem] text-muted-foreground">
      Release <Keys keys="⌥" class="h-3.5" /> to switch
    </div>
  {:else}
    <input
      bind:this={input}
      bind:value={query}
      {onkeydown}
      placeholder={picker.prompt}
      spellcheck="false"
      class="border-b border-border bg-transparent px-2 py-1.5 text-xs/relaxed text-foreground outline-none placeholder:text-muted-foreground"
    />
  {/if}
  <div bind:this={list} {onscroll} class="scroll-quiet min-h-0 flex-1 overflow-y-auto py-0.5">
    {#each shown as row, i (row.kind === "thread" ? row.entry.id : row.kind)}
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <div
        data-row={i}
        class="mx-0.5 flex items-center gap-1.5 rounded-sm px-1.5 py-0.5 {i === active
          ? 'bg-accent text-foreground'
          : 'text-foreground/80'}"
        onclick={() => choose(i)}
      >
        {#if row.kind === "none"}
          <span class="min-w-0 flex-1 truncate italic">No thread</span>
          <span class="shrink-0 text-[0.625rem] tabular-nums text-muted-foreground/70">{row.count}</span>
        {:else if row.kind === "create"}
          <Plus class="size-3 shrink-0 text-primary" />
          <span class="min-w-0 flex-1 truncate">{picker.createLabel?.(row.name)}</span>
          <Keys keys={picker.createFirst ? "↵" : "⇧↵"} />
        {:else if row.kind === "thread"}
          {@render thread(row.entry)}
        {/if}
      </div>
    {:else}
      <div class="px-2 py-1 text-xs text-muted-foreground/70">No threads yet. Type a name to create one.</div>
    {/each}
    {#if shown.length < rows.length}<div style:height="{(rows.length - shown.length) * rowHeight}px"></div>{/if}
  </div>
  {#if picker.alt ?? picker.drop}
    <div class="flex items-center gap-1 border-t border-border px-2 py-0.5 text-[0.625rem] text-muted-foreground/70">
      {#if picker.alt}<Keys keys="⌥↵" class="h-3.5" />{picker.alt.hint}{/if}{#if picker.alt && picker.drop},{/if}
      {#if picker.drop}<Keys keys="⌘⌫" class="h-3.5" />{picker.drop.hint}{/if}
    </div>
  {/if}
</div>
