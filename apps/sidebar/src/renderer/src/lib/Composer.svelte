<script lang="ts">
  import { Icon } from "@context/ui";
  // The entry box: CodeMirror with vim, where new entries are written. Below it, where the entry
  // will go, its stance and its pin; above it, the # picker while one is open, else with a
  // stance, what the other self said in the thread (⇥ filters the thread to that). Each thread
  // (and no thread) has its own draft in it: going to another puts this one aside
  // (compose.svelte.ts).
  import { Copy } from "@context/dev-review";
  import { copyPlain } from "./copy";
  import { nameFontOf } from "./namefont";
  import { onDestroy, onMount, untrack } from "svelte";
  import { writeComposer } from "./writewindow";
  import { keepBoxChoices, keepBoxText } from "./drafts";
  import { onListItem } from "@context/editor";
  import type { Feature } from "$shared/features";
  import { titleOf, type Stance } from "$shared/model";
  import { choicesOf, compose, openBox, placeOf, removeDest, submitComposer, switchBox } from "./compose.svelte";
  import { createEditor, exitInsert, setDoc, type EditorHooks } from "./editor";
  import { stanceLine } from "./filter";
  import { setFilter } from "./filters.svelte";
  import { mention, mentionKey, pinFromEx, settleMention, watchMention } from "./mention.svelte";
  import { toOutline } from "./selection.svelte";
  import { openSwitcher } from "./pickers";
  import { STANCE_TONE } from "./stance";
  import { store } from "./store.svelte";
  import { tally } from "./tally";
  import { flash, focusRoot, ui } from "./ui.svelte";
  import { used } from "./usage";
  import { view } from "./view.svelte";
  import Keys from "./Keys.svelte";
  import MentionPicker from "./MentionPicker.svelte";
  import { linkKey, watchLink } from "./linkpick.svelte";
  import LinkPicker from "./LinkPicker.svelte";
  import { goToEntry } from "./goto";
  import StancePreview from "./StancePreview.svelte";

  let el: HTMLDivElement;

  /** A key of the entry box's own, counted as its feature (usage.ts) when it runs. */
  const key = (k: string, f: Feature, via: string, run: () => void) => ({
    key: k,
    run: () => {
      used(f, via);
      run();
      return true;
    },
  });

  /** ⌘1–⌘5 toggle the stance, ⌘0 clears it; ⌃T finds a thread to also file into, ⌃⇧T clears them. */
  const keys: EditorHooks["keys"] = [
    ...([1, 2, 3, 4, 5] as const).map((n: Stance) =>
      key(`Mod-${n}`, "write.stance", `⌘${n}`, () => (compose.stance = compose.stance === n ? null : n)),
    ),
    key("Mod-0", "write.stance-clear", "⌘0", () => (compose.stance = null)),
    key("Ctrl-t", "write.find-thread", "⌃T", () => openSwitcher({ purpose: "dest" })),
    key("Ctrl-Shift-t", "write.clear-threads", "⌃⇧T", () => (compose.extra = [])),
    key("Mod-Shift-Enter", "write.window", "⌘⇧↵", () => void writeComposer()),
  ];

  const hooks: EditorHooks = {
    submit: () => void settleMention().then(submitComposer),
    change: (text) => keepBoxText(compose.place, text),
    pin: pinFromEx,
    leave: toOutline,
    discard: () => {
      if (ui.composer) setDoc(ui.composer, "");
      focusRoot();
    },
    mode: (m) => (ui.vimMode = m),
    focus: (f) => {
      ui.composerFocused = f;
      if (!f) mention.at = null;
    },
    cursor: (v) => {
      watchMention(v);
      watchLink(v);
    },
    ref: (entry) => void goToEntry(entry),
    keys,
  };

  /** A chip clicked keeps the box's focus: you go on typing, and the row doesn't move under the
   *  pointer (the box's hints go when it loses focus). */
  const keepTyping = (e: MouseEvent): void => e.preventDefault();

  const plain = (e: KeyboardEvent): boolean => !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey;

  /** Esc in an empty entry box goes straight to the outline (nothing to edit in normal mode). */
  function leaveIfEmpty(e: KeyboardEvent): boolean {
    if (e.key !== "Escape" || !plain(e)) return false;
    const composer = ui.composer;
    if (!composer || composer.state.doc.length > 0) return false;
    used("write.leave-empty", "Esc");
    exitInsert(composer);
    toOutline();
    return true;
  }

  /** ⇥ while the stance preview shows: filter the thread to what it shows, its own entries (g/;
   *  naming the thread when it isn't the one on screen). */
  function filterToPreview(e: KeyboardEvent): boolean {
    const o = compose.other;
    // (On a list item, ⇥ moves it in: listindent.ts.)
    if (e.key !== "Tab" || !plain(e) || !o || mention.shown || (ui.composer && onListItem(ui.composer.state)))
      return false;
    const line = stanceLine(o.stances);
    used("preview.filter", "⇥");
    setFilter(o.thread, line, false);
    flash(
      o.thread === view.current?.id
        ? copyPlain("sidebar.composer.filter_preview", { line }, "here")
        : copyPlain("sidebar.composer.filter_preview", { thread: titleOf(store.model.get(o.thread)), line }, "thread"),
    );
    return true;
  }

  // Its choices, kept as they change (drafts.ts), so a restart doesn't lose them.
  $effect(() => {
    keepBoxChoices(compose.place, choicesOf());
  });

  // Another thread on screen: its own draft in the box.
  $effect(() => {
    const place = placeOf();
    untrack(() => switchBox(place));
  });

  onMount(() => {
    // (What was in it last time, if it wasn't sent: drafts.ts.)
    ui.composer = createEditor(el, {
      placeholder: copyPlain("sidebar.composer.placeholder"),
      hooks,
      doc: openBox(placeOf()),
    });
    // Ahead of vim and CodeMirror: the # picker's keys while it's open, Esc when empty, and ⇥
    // while the stance preview shows.
    el.addEventListener(
      "keydown",
      (e) => {
        const box = ui.composer;
        if (!(box && linkKey(e, box)) && !mentionKey(e) && !leaveIfEmpty(e) && !filterToPreview(e)) return;
        e.preventDefault();
        e.stopPropagation();
      },
      { capture: true },
    );
  });
  onDestroy(() => ui.composer?.destroy());
</script>

<footer class="relative shrink-0 border-t border-border px-2 pt-1.5 pb-1 {ui.composerFocused ? 'bg-muted/50' : ''}">
  <MentionPicker />
  {#if ui.composer}<LinkPicker editor={ui.composer} above />{/if}
  <StancePreview />
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions (clicking host padding focuses the CodeMirror composer) -->
  <!-- design-ignore: web/no-clickable-div -- CodeMirror mounts interactive contenteditable editor inside this host -->
  <div bind:this={el} class="max-h-40 min-h-[18px] overflow-y-auto" onclick={() => ui.composer?.focus()}></div>
  <div class="mt-1 flex min-w-0 flex-wrap items-center gap-1 text-[0.625rem] text-muted-foreground">
    <Icon name="arrow-right" class="size-3 text-muted-foreground/70" />
    {#if compose.into}
      <span class="max-w-36 truncate rounded-sm bg-secondary px-1 font-plain text-primary">{compose.into}</span>
    {/if}
    {#each compose.chips as d, i (d.id)}
      {#if d.extra}
        <button
          type="button"
          onmousedown={keepTyping}
          class="flex max-w-36 min-w-0 items-center gap-0.5 rounded-sm bg-muted py-px pr-0.5 pl-1 text-foreground/80 hover:bg-accent"
          title={copyPlain("sidebar.composer.remove_dest_title")}
          use:tally={"write.remove-thread"}
          onclick={() => removeDest(d.id)}
        >
          <span class="truncate {nameFontOf(d.id)}">{d.title}</span><Icon name="x" class="size-3 shrink-0 opacity-60" />
        </button>
      {:else}
        <span
          class="max-w-36 truncate rounded-sm px-1 {nameFontOf(d.id)} {i === 0
            ? 'bg-secondary text-primary'
            : 'bg-muted text-foreground/80'}"
        >
          {d.title}
        </span>
      {/if}
    {:else}
      {#if !compose.into}<span class="italic"><Copy id="sidebar.composer.no_thread" /></span>{/if}
    {/each}
    {#if ui.composerFocused}
      <span class="flex items-center gap-1 px-1 text-muted-foreground/70">
        <Keys keys="#" class="h-3.5" /><Copy id="sidebar.composer.mention_hint" />
      </span>
    {/if}
    <span class="flex-1"></span>
    {#if compose.stance}
      <button
        type="button"
        onmousedown={keepTyping}
        class="flex items-center gap-0.5 rounded-sm py-px pr-0.5 pl-1 tabular-nums hover:opacity-80 {STANCE_TONE[
          compose.stance
        ]}"
        title={copyPlain("sidebar.composer.clear_stance_title")}
        use:tally={"write.stance-clear"}
        onclick={() => (compose.stance = null)}
      >
        <Copy id="sidebar.composer.stance_chip" params={{ stance: compose.stance }} /><Icon
          name="x"
          class="size-3 opacity-60"
        />
      </button>
    {/if}
    {#if compose.pin !== null}
      <!-- With no thread to write into, it's pinned overall, and says so. -->
      <button
        type="button"
        onmousedown={keepTyping}
        class="flex items-center gap-0.5 rounded-sm bg-muted py-px pr-0.5 pl-1 text-foreground/80 hover:bg-accent"
        title={copyPlain("sidebar.composer.unpin_title")}
        use:tally={"write.unpin"}
        onclick={() => (compose.pin = null)}
      >
        <Copy
          id="sidebar.composer.pin_chip"
          variant={compose.dests.length ? "here" : "overall"}
          params={{ term: compose.pin }}
        /><Icon name="x" class="size-3 opacity-60" />
      </button>
    {/if}
    {#if compose.today}
      <button
        type="button"
        onmousedown={keepTyping}
        class="flex items-center gap-0.5 rounded-sm bg-muted py-px pr-0.5 pl-1 text-foreground/80 hover:bg-accent"
        title={copyPlain("sidebar.composer.off_today_title")}
        use:tally={"write.off-today"}
        onclick={() => (compose.today = false)}
      >
        <Copy id="sidebar.composer.on_today" /><Icon name="x" class="size-3 opacity-60" />
      </button>
    {/if}
    {#if ui.composerFocused}<Keys keys="⌘↵" />{/if}
  </div>
</footer>
