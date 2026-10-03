<script lang="ts">
  // Thread finder. "go" switches, "dest" adds a destination to the composer, "file" files the
  // selected entry, "move" moves it out of one thread into another; "cycle" is the ⌥Tab app-switcher view (no input — release ⌥ to switch).
  import { onMount, tick } from "svelte";
  import { titleOf, type Entry, type Id } from "$shared/model";
  import { fuzzyScore } from "$shared/fuzzy";
  import { ago } from "./time";
  import Keys from "./Keys.svelte";
  import Plus from "@lucide/svelte/icons/plus";
  import X from "@lucide/svelte/icons/x";

  let {
    purpose,
    items,
    currentId,
    cycleIndex = 0,
    unfiled = 0,
    parentTitle,
    marked,
    now,
    onchoose,
    oncreate,
    onclose,
  }: {
    purpose: "go" | "dest" | "file" | "move" | "child" | "in" | "up" | "cycle";
    items: Entry[];
    currentId?: Id;
    cycleIndex?: number;
    /** Count of unfiled entries; shown as a first row in "go". */
    unfiled?: number;
    /** For "child": the thread the new one goes inside. */
    parentTitle?: string;
    /** Threads that picking would remove rather than add (shown with "remove"). */
    marked?: Set<Id>;
    now: number;
    onchoose: (id: Id) => void;
    oncreate: (name: string) => void;
    onclose: () => void;
  } = $props();

  let query = $state("");
  let sel = $state(0);
  let input = $state<HTMLInputElement>();
  let list = $state<HTMLDivElement>();

  type Row = { kind: "thread"; entry: Entry } | { kind: "create"; name: string } | { kind: "unfiled"; count: number };
  const UNFILED = "__unfiled__";

  const rows = $derived.by((): Row[] => {
    const q = query.trim();
    const ranked = q
      ? items
          .map((entry) => ({ entry, s: fuzzyScore(q, titleOf(entry)) - (entry.state === "resolved" ? 6 : 0) }))
          .filter((x) => x.s > 0)
          .sort((a, b) => b.s - a.s)
          .map((x) => x.entry)
      : items;
    const out: Row[] = ranked.map((entry) => ({ kind: "thread", entry }));
    const exact = items.some((e) => titleOf(e).toLowerCase() === q.toLowerCase());
    // A sub-thread is usually new: offer creating it first, existing threads after.
    if (q && purpose === "child") out.unshift({ kind: "create", name: q });
    else if (q && !exact && purpose !== "cycle" && purpose !== "up") out.push({ kind: "create", name: q });
    if (unfiled > 0 && (!q || fuzzyScore(q, "unfiled") > 0)) out.unshift({ kind: "unfiled", count: unfiled });
    return out;
  });

  const active = $derived(purpose === "cycle" ? cycleIndex : sel);

  // Empty query: like ⌘Tab, start on the thread behind the current one.
  $effect(() => {
    const i = rows.findIndex((r) => r.kind === "thread");
    const first = rows[i];
    sel =
      !query.trim() && purpose === "go" && first?.kind === "thread" && first.entry.id === currentId && rows.length > i + 1
        ? i + 1
        : !query.trim() && i > 0
          ? i
          : 0;
  });

  $effect(() => {
    void active;
    void tick().then(() => list?.querySelector(`[data-row="${active}"]`)?.scrollIntoView({ block: "nearest" }));
  });

  function choose(i: number): void {
    const row = rows[i];
    if (!row) return;
    if (row.kind === "create") oncreate(row.name);
    else if (row.kind === "unfiled") onchoose(UNFILED);
    else onchoose(row.entry.id);
  }

  function onkeydown(e: KeyboardEvent): void {
    const down = e.key === "ArrowDown" || (e.ctrlKey && (e.key === "n" || e.key === "j"));
    const up = e.key === "ArrowUp" || (e.ctrlKey && (e.key === "p" || e.key === "k"));
    if (down || up) {
      e.preventDefault();
      const n = rows.length;
      if (n) sel = (sel + (down ? 1 : -1) + n) % n;
    } else if (e.key === "Enter") {
      e.preventDefault();
      if ((e.metaKey || e.shiftKey) && query.trim()) oncreate(query.trim());
      else if (rows.length) choose(sel);
      else if (query.trim()) oncreate(query.trim());
    } else if (e.key === "Escape" || (e.ctrlKey && e.key === "c")) {
      e.preventDefault();
      onclose();
    }
    e.stopPropagation();
  }

  const PROMPT: Record<string, string> = {
    go: "Switch to thread…",
    dest: "Also file into…",
    file: "File entry into…",
    move: "Move entry to…",
    child: "New thread inside…",
    in: "Put this thread in…",
    up: "Up to…",
    cycle: "",
  };

  onMount(() => input?.focus());
</script>

<div class="flex max-h-full flex-col overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground shadow-lg">
  {#if purpose === "cycle"}
    <div class="flex items-center gap-1 border-b border-border px-2 py-1 text-[0.625rem] text-muted-foreground">
      Release <Keys keys="⌥" class="h-3.5" /> to switch
    </div>
  {:else}
    <input
      bind:this={input}
      bind:value={query}
      {onkeydown}
      placeholder={purpose === "child" && parentTitle ? `New thread inside ${parentTitle}…` : PROMPT[purpose]}
      spellcheck="false"
      class="border-b border-border bg-transparent px-2 py-1.5 text-xs/relaxed text-foreground outline-none placeholder:text-muted-foreground"
    />
  {/if}
  <div bind:this={list} class="scroll-quiet min-h-0 flex-1 overflow-y-auto py-0.5">
    {#each rows as row, i (row.kind === "thread" ? row.entry.id : row.kind)}
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <div
        data-row={i}
        class="mx-0.5 flex items-center gap-1.5 rounded-sm px-1.5 py-0.5 {i === active ? 'bg-accent text-foreground' : 'text-foreground/80'}"
        onclick={() => choose(i)}
      >
        {#if row.kind === "unfiled"}
          <span class="min-w-0 flex-1 truncate italic">No thread</span>
          <span class="shrink-0 text-[0.625rem] tabular-nums text-muted-foreground/70">{row.count}</span>
        {:else if row.kind === "create"}
          <Plus class="size-3 shrink-0 text-primary" />
          <span class="min-w-0 flex-1 truncate"
            >{purpose === "child"
              ? `“${row.name}” inside ${parentTitle ?? "this thread"}`
              : purpose === "in"
                ? `New thread “${row.name}”, and put this in it`
                : purpose === "move"
                  ? `New thread “${row.name}”, and move this there`
                : `New thread “${row.name}”`}</span
          >
          <Keys keys={purpose === "child" ? "↵" : "⇧↵"} />
        {:else}
          {@const e = row.entry}
          <span class="min-w-0 flex-1 truncate {e.state === 'resolved' ? 'text-muted-foreground/70 line-through decoration-muted-foreground/40' : ''}"
            >{titleOf(e)}</span
          >
          {#if e.id === currentId}<span class="text-[0.625rem] text-primary">current</span>{/if}
          {#if marked?.has(e.id)}<span class="flex shrink-0 items-center gap-0.5 text-[0.625rem] text-muted-foreground"
              ><X class="size-3" />remove</span
            >{/if}
          <span class="flex shrink-0 items-center gap-1 tabular-nums text-muted-foreground/70"
            ><span class="rounded-sm bg-muted px-1" title="entries">{e.members.size}</span>{ago(e.activeAt, now)}</span
          >
        {/if}
      </div>
    {:else}
      <div class="px-2 py-1 text-xs text-muted-foreground/70">No threads yet. Type a name to create one.</div>
    {/each}
  </div>
</div>
