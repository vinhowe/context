<script lang="ts">
  import { FloatingSurface, Icon, Tooltip } from "@context/ui";
  // The thread finder, and the ⌥Tab switcher (no input there: releasing ⌥ switches). What it
  // lists and what picking does come from a picker (pickers.ts).
  import { Copy } from "@context/dev-review";
  import { copyPlain, copyPlainRef, draftPlaceholder } from "./copy";
  import { nameFont } from "./namefont";
  import { onMount, tick, untrack } from "svelte";
  import { CHILD_BIAS } from "./kin";
  import { view } from "./view.svelte";
  import { titleOf, type Entry, type Id } from "$shared/model";
  import { fuzzyFilter, fuzzyMatch, listStep } from "@context/ui/keys";
  import { exactMatch } from "$shared/fuzzy";
  import { nameKey, sharedNames, whereIn } from "$shared/names";
  import { ancestorTrail, isAddressable, resolvePath, segmentLabel } from "./outlinepath";
  import { plainTitleOf, UNMASKED } from "./refchips";
  import { store } from "./store.svelte";
  import type { OutlinerAction } from "./outliner-actions";
  import type { Picker } from "./pickers";
  import { ago } from "./time";
  import { track } from "./track";
  import { canModifyThread, deleteThreadEntry } from "./thread-ops";
  import { closeOverlay } from "./ui.svelte";
  import { used } from "./usage";
  import Keys from "./Keys.svelte";
  import SwitcherRowActions from "./SwitcherRowActions.svelte";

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
    tags?: ReadonlyMap<Id, string>;
    onclose: () => void;
  } = $props();

  /** Names two threads listed share: each says where it lives (the row says when it was active). */
  const twins = $derived(sharedNames([...picker.items, ...(picker.exactOnly ?? [])]));
  /** Where a thread lives ("in Home and Work"), if another listed shares its name. */
  const homeIfTwin = (e: Entry): string | undefined =>
    twins.has(nameKey(titleOf(e))) ? whereIn(store.model, e) : undefined;

  let query = $state(untrack(() => picker.query ?? ""));
  let input = $state<HTMLInputElement>();
  let list = $state<HTMLDivElement>();
  let actionsEntryId = $state<Id | null>(null);
  let rowActionsRef = $state<{ handleKeydown: (e: KeyboardEvent) => void } | null>(null);

  type Row =
    | { kind: "command"; action: OutlinerAction }
    | { kind: "thread"; entry: Entry; trail?: readonly Entry[] }
    | { kind: "create"; names: readonly string[]; parent?: Entry; trail?: readonly Entry[] }
    | { kind: "none"; count: number };

  const bareItems = $derived(
    picker.keepLocal ? picker.items : picker.items.filter((t) => isAddressable(store.model, t)),
  );

  /** Resolved threads rank below live ones that match as well, and weak matches drop out. */
  // Finished threads sink; threads inside the one you're in rise (kin.ts).
  const sink = (e: Entry): number => (e.state === "resolved" ? -6 : 0) + (view.children.has(e.id) ? CHILD_BIAS : 0);

  function withCreate(out: Row[], q: string): Row[] {
    // A sub-thread is usually new: offer creating it first, existing threads after.
    if (picker.createFirst) return [{ kind: "create", names: [q] }, ...out];
    const taken = exactMatch(q, [...bareItems, ...(picker.exactOnly ?? [])], titleOf);
    if (picker.createLabel && !taken) return [...out, { kind: "create", names: [q] }];
    return out;
  }

  function rankCommands(q: string): Row[] {
    const cmds = picker.commands;
    if (!cmds?.length) return [];
    const matched = q ? fuzzyFilter(cmds, q, (a) => `${a.title} ${a.category} ${a.keywords}`).map((m) => m.item) : cmds;
    return matched.map((action) => ({ kind: "command", action }));
  }

  function rankPath(q: string): Row[] {
    const res = resolvePath(store.model, q, {
      roots: bareItems,
      current: view.current,
      hidden: view.hidden,
      limit: 20,
    });
    if (!res) return [];
    const out: Row[] = res.matches.map(({ entry, trail }) => ({ kind: "thread", entry, trail }));
    if (res.create && picker.createLabel) {
      out.push({ kind: "create", names: res.create.names, parent: res.create.parent, trail: res.create.trail });
    }
    return out;
  }

  function rankThreads(q: string): Row[] {
    if (q.includes("/")) return rankPath(q);
    const secret = q ? exactMatch(q, picker.exactOnly ?? [], titleOf) : undefined;
    const ranked = q ? fuzzyFilter(bareItems, q, titleOf, { bias: sink, minScore: 0 }).map((m) => m.item) : bareItems;
    const threads: Row[] = (secret ? [secret, ...ranked] : ranked).map((entry) => {
      const trail = ancestorTrail(store.model, entry, view.current?.id);
      return trail.length ? { kind: "thread", entry, trail } : { kind: "thread", entry };
    });
    return q ? withCreate(threads, q) : threads;
  }

  const rows = $derived.by((): Row[] => {
    if (picker.textPrompt) return [];
    const q = query.trim();
    const commands = rankCommands(q);
    if (picker.commands && !q) return commands;
    const out = [...commands, ...rankThreads(q)];
    const none = picker.noThread;
    return none && (!q || fuzzyMatch("no thread", q) !== null) ? [{ kind: "none", count: none.count }, ...out] : out;
  });

  /** Empty query: the first thread, or like ⌘Tab, the one behind the current thread. */
  function startRow(): number {
    if (query.trim() || picker.commands) return 0;
    const i = rows.findIndex((r) => r.kind === "thread");
    const first = rows[i];
    const behind =
      picker.startBehind && first?.kind === "thread" && first.entry.id === currentId && rows.length > i + 1;
    return behind ? i + 1 : Math.max(i, 0);
  }

  // Keys move it; a new query or a change to the list starts it over.
  let sel = $derived(startRow());
  const active = $derived(cycle ?? sel);
  const actionsEntry = $derived(actionsEntryId ? store.model.get(actionsEntryId) : undefined);

  function activeThread(): Entry | undefined {
    const row = rows[sel];
    return row?.kind === "thread" ? row.entry : undefined;
  }

  function closeRowActions(): void {
    actionsEntryId = null;
    void tick().then(() => input?.focus());
  }

  const isActionMenuKey = (e: KeyboardEvent): boolean =>
    e.key === "Tab" || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k");

  const isRowDeleteKey = (e: KeyboardEvent): boolean => (e.metaKey || e.ctrlKey) && e.key === "Backspace";

  function handleRowActionKey(e: KeyboardEvent): boolean {
    if (!picker.rowActions || cycle !== undefined) return false;
    const thread = activeThread();
    if (!thread) return false;
    if (isActionMenuKey(e)) {
      e.preventDefault();
      actionsEntryId = thread.id;
      return true;
    }
    if (isRowDeleteKey(e) && canModifyThread(thread)) {
      e.preventDefault();
      used("thread.delete", "⌘⌫");
      void deleteThreadEntry(thread);
      return true;
    }
    return false;
  }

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
    if (!row) return;
    if (row.kind === "command") {
      if (!row.action.opensOverlay) closeOverlay();
      void row.action.run();
    } else if (row.kind === "create") void picker.create(row.names, row.parent?.id);
    else if (row.kind === "none") picker.noThread?.choose();
    else void picker.choose(row.entry.id);
  }

  /** ↵ picks the highlighted row; ⇧↵ or ⌘↵ (or ↵ with nothing listed) makes the query a thread. */
  function enter(create: boolean): void {
    if (picker.textPrompt) {
      void picker.textPrompt.submit(query);
      return;
    }
    const q = query.trim();
    if (q && (create || !rows.length) && picker.createLabel) {
      const offer = rows.find((r): r is Extract<Row, { kind: "create" }> => r.kind === "create");
      if (offer) void picker.create(offer.names, offer.parent?.id);
      else if (!q.includes("/")) void picker.create([q]);
    } else if (rows.length) choose(sel);
  }

  /** ⌥↵: the picker's other action, on the highlighted row. */
  function alt(): void {
    const row = rows[sel];
    if (row?.kind === "thread") void picker.alt?.run(row.entry.id);
  }

  /** What ↵ does, with what's held: ⌥ the other action, ⇧ or ⌘ make a thread. */
  function onEnter(e: KeyboardEvent): void {
    if (e.altKey && picker.alt) alt();
    else enter(e.metaKey || e.shiftKey);
  }

  function onkeydown(e: KeyboardEvent): void {
    e.stopPropagation();
    if (actionsEntry) {
      rowActionsRef?.handleKeydown(e);
      return;
    }
    if (handleRowActionKey(e)) return;
    const step = listStep(e);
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
    if (picker.textPrompt) input?.select();
    // (Rows are one line each: the first says how tall the rest are.)
    if (rows.length > AHEAD) rowHeight = list?.querySelector("[data-row]")?.getBoundingClientRect().height ?? rowHeight;
  });
</script>

{#snippet thread(e: Entry, trail?: readonly Entry[])}
  <span
    class="min-w-0 flex-1 truncate {nameFont(e)} {e.state === 'resolved'
      ? 'text-muted-foreground/70 line-through decoration-muted-foreground/40'
      : ''}"
  >
    {#if trail?.length}<span class="text-muted-foreground/75">
        {`${trail.map(segmentLabel).join(" / ")} / `}
      </span>{/if}{plainTitleOf(store.model, e, view.hidden.has(e.id) ? UNMASKED : view.hidden)}
  </span>
  {@const home = trail?.length ? undefined : homeIfTwin(e)}
  {#if home}<span class="max-w-[35%] shrink-0 truncate text-3xs text-muted-foreground/70">{home}</span>{/if}
  {#if tags?.has(e.id)}<span class="shrink-0 text-3xs text-muted-foreground/70">{tags.get(e.id)}</span>{/if}
  {#if e.id === currentId}<span class="text-3xs text-primary"><Copy id="sidebar.switcher.current" /></span>{/if}
  {#if picker.marked?.has(e.id)}<span class="flex shrink-0 items-center gap-0.5 text-3xs text-muted-foreground">
      <Icon name="x" class="size-3" /><Copy id="sidebar.switcher.remove" />
    </span>{/if}
  {#if picker.detail?.has(e.id)}
    <span class="max-w-[60%] shrink-0 truncate text-muted-foreground/70">{picker.detail.get(e.id)}</span>
  {:else}
    <span class="flex shrink-0 items-center gap-1 font-sans tabular-nums text-muted-foreground/70">
      <Tooltip label={copyPlain("sidebar.switcher.entries_title")} side="top">
        <span class="rounded-sm bg-muted px-1">
          {e.members.size}
        </span>
      </Tooltip>{ago(e.activeAt, now)}
    </span>
  {/if}
{/snippet}

<FloatingSurface kind="palette" class="flex max-h-full flex-col">
  {#if cycle !== undefined}
    <div class="flex items-center gap-1 border-b border-pod-border px-2.5 py-1 text-2xs text-muted-foreground">
      <Copy id="sidebar.switcher.cycle_prefix" />
      <Keys keys="⌥" class="h-3.5" />
      <Copy id="sidebar.switcher.cycle_suffix" />
    </div>
  {:else}
    {#if picker.textPrompt}
      <div
        class="flex items-center justify-between gap-2 border-b border-pod-border px-2.5 py-1 text-2xs text-muted-foreground"
      >
        <span class="min-w-0 truncate">
          <Copy
            id={picker.textPrompt.hint.copy}
            params={picker.textPrompt.hint.params}
            variant={picker.textPrompt.hint.variant}
          />
        </span>
        <Keys keys="↵" class="h-3.5 shrink-0" />
      </div>
    {/if}
    <input
      bind:this={input}
      bind:value={query}
      {onkeydown}
      placeholder={picker.prompt ? copyPlainRef(picker.prompt) : ""}
      spellcheck="false"
      class="border-b border-pod-border bg-transparent px-2.5 py-1.5 text-[13px]/relaxed text-foreground outline-none placeholder:text-muted-foreground {draftPlaceholder(
        picker.prompt?.copy,
      )}"
    />
  {/if}
  {#if actionsEntry}
    <SwitcherRowActions
      bind:this={rowActionsRef}
      entry={actionsEntry}
      onopen={() => {
        const id = actionsEntry.id;
        actionsEntryId = null;
        void picker.choose(id);
      }}
      onback={closeRowActions}
    />
  {:else if !picker.textPrompt}
    <div bind:this={list} {onscroll} class="scroll-quiet min-h-0 flex-1 overflow-y-auto p-1">
      {#each shown as row, i (row.kind === "thread" ? row.entry.id : row.kind === "command" ? row.action.id : row.kind)}
        <button
          type="button"
          tabindex={-1}
          data-row={i}
          class="flex min-h-7 w-full items-center gap-1.5 rounded-control px-2 py-1 text-left transition-colors {i ===
          active
            ? 'bg-pod-hover text-foreground'
            : row.kind === 'command' && row.action.danger
              ? 'text-destructive/90 hover:bg-pod-hover'
              : 'text-foreground/80 hover:bg-pod-hover'}"
          onclick={() => choose(i)}
        >
          {#if row.kind === "command"}
            <Icon
              name={row.action.icon}
              class="size-3.5 shrink-0 {row.action.danger ? 'text-destructive' : 'text-muted-foreground'}"
            />
            <span class="min-w-0 flex-1 truncate">{row.action.title}</span>
            {#if row.action.shortcut}
              <Keys keys={row.action.shortcut} class="h-3.5 shrink-0" />
            {/if}
          {:else if row.kind === "none"}
            <span class="min-w-0 flex-1 truncate italic"><Copy id="sidebar.switcher.no_thread" /></span>
            <span class="shrink-0 text-3xs font-sans tabular-nums text-muted-foreground/70">{row.count}</span>
          {:else if row.kind === "create"}
            {@const display = row.names.join(" / ")}
            {@const label = row.parent
              ? {
                  copy: "sidebar.picker.new_child" as const,
                  params: { name: display, parent: (row.trail ?? [row.parent]).map(segmentLabel).join(" / ") },
                }
              : picker.createLabel?.(display)}
            <Icon name="plus" class="size-3 shrink-0 text-primary" />
            <span class="min-w-0 flex-1 truncate">
              {#if label}<Copy
                  id={label.copy}
                  params={label.params}
                  variant={"variant" in label ? label.variant : undefined}
                />{/if}
            </span>
            <Keys keys={picker.createFirst ? "↵" : "⇧↵"} />
          {:else}
            {@render thread(row.entry, row.trail)}
          {/if}
        </button>
      {:else}
        <div class="px-2 py-1 text-xs text-muted-foreground/70">
          <Copy id={picker.commands ? "sidebar.palette.empty" : "sidebar.switcher.empty"} />
        </div>
      {/each}
      {#if shown.length < rows.length}<div style:height="{(rows.length - shown.length) * rowHeight}px"></div>{/if}
    </div>
  {/if}
  {#if picker.alt}
    <div class="flex items-center gap-1 border-t border-pod-border px-2.5 py-1 text-2xs text-muted-foreground/70">
      <Keys keys="⌥↵" class="h-3.5" /><Copy
        id={picker.alt.hint.copy}
        params={picker.alt.hint.params}
        variant={picker.alt.hint.variant}
      />
    </div>
  {:else if picker.rowActions && cycle === undefined && !actionsEntry && activeThread()}
    <div class="flex items-center gap-3 border-t border-pod-border px-2.5 py-1 text-2xs text-muted-foreground/70">
      <span class="inline-flex items-center gap-1">
        <Keys keys="⇥" class="h-3.5" /><Copy id="sidebar.switcher.actions_hint" />
      </span>
      <span class="inline-flex items-center gap-1">
        <Keys keys="⌘⌫" class="h-3.5" /><Copy id="sidebar.switcher.delete_hint" />
      </span>
    </div>
  {/if}
</FloatingSurface>
