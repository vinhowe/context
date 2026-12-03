<script lang="ts">
  import { Icon, Tooltip } from "@context/ui";
  // The breathing floating entry box: rests as a 38px Canvas FloatingBar-geometry pod while
  // browsing, expanding on focus or when a draft/chips exist into a concentric 16px squircle
  // writing pod with uniform h-7 (28px) controls, persistent Vim mode indicator, and a single
  // sculpted bevelled submit action with a shared @context/ui Canvas-style tooltip.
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
  import { modeOf } from "./status";
  import { store } from "./store.svelte";
  import { tally } from "./tally";
  import { flash, focusRoot, ui } from "./ui.svelte";
  import { used } from "./usage";
  import { view } from "./view.svelte";
  import { editing } from "./mdmode.svelte";
  import MentionPicker from "./MentionPicker.svelte";
  import { linkKey, watchLink } from "./linkpick.svelte";
  import LinkPicker from "./LinkPicker.svelte";
  import { goToEntry } from "./goto";
  import StancePreview from "./StancePreview.svelte";

  let el: HTMLDivElement;
  let draftText = $state("");

  const hasDraft = $derived(draftText.trim().length > 0);
  const extraDests = $derived(compose.chips.filter((d) => d.extra));
  const baseDests = $derived(compose.chips.filter((d) => !d.extra));
  const hasChoices = $derived(
    extraDests.length > 0 || compose.stance !== null || compose.pin !== null || compose.today,
  );
  const expanded = $derived(ui.composerFocused || hasDraft || hasChoices);
  const mode = $derived(modeOf());
  const modePillClass = $derived(
    mode === "visual"
      ? "bg-amber-500 text-black"
      : mode === "normal" || mode === "insert" || mode === "write"
        ? "text-muted-foreground"
        : "bg-(--color-pod-hover) text-foreground",
  );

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
    change: (text) => {
      draftText = text;
      keepBoxText(compose.place, text);
    },
    pin: pinFromEx,
    leave: toOutline,
    discard: () => {
      if (ui.composer) setDoc(ui.composer, "");
      draftText = "";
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

  /** A chip clicked keeps the box's focus so typing continues uninterrupted. */
  const keepTyping = (e: MouseEvent): void => e.preventDefault();

  function openDestPicker(): void {
    used("write.find-thread", "click");
    openSwitcher({ purpose: "dest" });
  }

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

  /** ⇥ while the stance preview shows: filter the thread to what it shows. */
  function filterToPreview(e: KeyboardEvent): boolean {
    const o = compose.other;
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

  function insertHash(): void {
    const box = ui.composer;
    if (!box) return;
    box.focus();
    const pos = box.state.selection.main.head;
    box.dispatch({ changes: { from: pos, to: pos, insert: "#" }, selection: { anchor: pos + 1 } });
  }

  function submitClick(): void {
    if (!hasDraft) return;
    void settleMention().then(submitComposer);
  }

  // Its choices, kept as they change (drafts.ts), so a restart doesn't lose them.
  $effect(() => {
    keepBoxChoices(compose.place, choicesOf());
  });

  // Another thread on screen: its own draft in the box.
  $effect(() => {
    const place = placeOf();
    untrack(() => {
      switchBox(place);
      draftText = ui.composer?.state.doc.toString() ?? "";
    });
  });

  onMount(() => {
    const initial = openBox(placeOf());
    draftText = initial;
    ui.composer = createEditor(el, {
      placeholder: copyPlain("sidebar.composer.placeholder"),
      hooks,
      doc: initial,
    });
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

<footer class="pointer-events-auto relative shrink-0">
  <MentionPicker />
  {#if ui.composer}<LinkPicker editor={ui.composer} above />{/if}
  <StancePreview />

  <div
    data-surface="pod"
    class="surface-pod border transition-[box-shadow,border-color] {expanded
      ? `flex flex-col gap-1.5 rounded-dock p-1.5 ${ui.composerFocused ? 'surface-pod-focused' : ''}`
      : 'flex items-center gap-1 rounded-pod p-1'}"
  >
    {#if !expanded}
      <button
        type="button"
        tabindex={-1}
        aria-label={copyPlain("sidebar.composer.placeholder")}
        class="inline-flex size-7 shrink-0 items-center justify-center rounded-pod-control text-muted-foreground transition-colors hover:bg-(--color-pod-hover) hover:text-foreground"
        onclick={() => ui.composer?.focus()}
      >
        <Icon name="plus" class="size-3.5" />
      </button>
    {/if}

    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions (clicking host padding focuses the CodeMirror composer) -->
    <!-- design-ignore: web/no-clickable-div -- CodeMirror mounts interactive contenteditable editor inside this host -->
    <div
      bind:this={el}
      class={expanded
        ? "max-h-40 min-h-5 overflow-y-auto px-1.5 pt-1 pb-0.5 [&_.cm-editor]:w-full"
        : "flex h-7 min-w-0 flex-1 items-center overflow-hidden [&_.cm-editor]:w-full"}
      onclick={() => ui.composer?.focus()}
    ></div>

    {#if !expanded}
      {#if ui.windowFocused}
        <span
          class="ui-trim inline-flex h-7 shrink-0 items-center rounded-pod-control px-2 text-3xs font-semibold tracking-wider uppercase {modePillClass}"
        >
          <span><Copy id="sidebar.mode.badge" variant={mode} /></span>
        </span>
      {/if}
    {:else}
      {#if hasChoices}
        <!-- Wrapping secondary chip row for extra cross-posts, stance, pin, and today -->
        <div class="flex min-w-0 flex-wrap items-center gap-1 text-2xs text-muted-foreground">
          {#each extraDests as d (d.id)}
            <button
              type="button"
              onmousedown={keepTyping}
              class="ui-trim inline-flex h-6 max-w-36 min-w-0 items-center gap-1 rounded-pod-control bg-(--color-pod-hover) pr-1.5 pl-2 font-medium text-foreground transition-colors hover:bg-accent"
              title={copyPlain("sidebar.composer.remove_dest_title")}
              use:tally={"write.remove-thread"}
              onclick={() => removeDest(d.id)}
            >
              <span class="truncate {nameFontOf(d.id)}">{d.title}</span>
              <Icon name="x" class="size-2.5 shrink-0 text-muted-foreground" />
            </button>
          {/each}

          {#if compose.stance}
            <button
              type="button"
              onmousedown={keepTyping}
              class="ui-trim inline-flex h-6 items-center gap-1 rounded-pod-control pr-1.5 pl-2 font-semibold tabular-nums hover:opacity-80 {STANCE_TONE[
                compose.stance
              ]}"
              title={copyPlain("sidebar.composer.clear_stance_title")}
              use:tally={"write.stance-clear"}
              onclick={() => (compose.stance = null)}
            >
              <span><Copy id="sidebar.composer.stance_chip" params={{ stance: compose.stance }} /></span>
              <Icon name="x" class="size-2.5 opacity-60" />
            </button>
          {/if}

          {#if compose.pin !== null}
            <button
              type="button"
              onmousedown={keepTyping}
              class="ui-trim inline-flex h-6 items-center gap-1 rounded-pod-control bg-(--color-pod-hover) pr-1.5 pl-2 text-foreground/85 hover:bg-accent"
              title={copyPlain("sidebar.composer.unpin_title")}
              use:tally={"write.unpin"}
              onclick={() => (compose.pin = null)}
            >
              <span>
                <Copy
                  id="sidebar.composer.pin_chip"
                  variant={compose.dests.length ? "here" : "overall"}
                  params={{ term: compose.pin }}
                />
              </span>
              <Icon name="x" class="size-2.5 opacity-60" />
            </button>
          {/if}

          {#if compose.today}
            <button
              type="button"
              onmousedown={keepTyping}
              class="ui-trim inline-flex h-6 items-center gap-1 rounded-pod-control bg-(--color-pod-hover) pr-1.5 pl-2 text-foreground/85 hover:bg-accent"
              title={copyPlain("sidebar.composer.off_today_title")}
              use:tally={"write.off-today"}
              onclick={() => (compose.today = false)}
            >
              <span><Copy id="sidebar.composer.on_today" /></span>
              <Icon name="x" class="size-2.5 opacity-60" />
            </button>
          {/if}
        </div>
      {/if}

      <!-- Single-line never-wrapping h-7 (28px) concentric control rail: 10px inner + 6px inset = 16px outer -->
      <div class="flex min-w-0 flex-nowrap items-center gap-1 text-2xs text-muted-foreground">
        <div class="flex min-w-0 flex-1 items-center gap-1">
          {#if compose.into}
            <Tooltip
              label={copyPlain("sidebar.composer.choose_dest_title")}
              shortcut="⌃T"
              side="top"
              align="start"
              class="min-w-0 shrink"
            >
              <button
                type="button"
                class="ui-trim inline-flex h-7 min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-pod-control bg-(--color-pod-hover) px-2 font-sans font-medium text-foreground transition-colors hover:bg-accent"
                onclick={openDestPicker}
              >
                <Icon name="layers" class="size-3 shrink-0 text-muted-foreground" />
                <span class="min-w-0 truncate">{compose.into}</span>
              </button>
            </Tooltip>
          {:else if baseDests.length}
            {#each baseDests as d, i (d.id)}
              <Tooltip
                label={copyPlain("sidebar.composer.choose_dest_title")}
                shortcut="⌃T"
                side="top"
                align="start"
                class="min-w-0 shrink"
              >
                <button
                  type="button"
                  class="ui-trim inline-flex h-7 min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-pod-control bg-(--color-pod-hover) px-2 font-medium transition-colors hover:bg-accent {nameFontOf(
                    d.id,
                  )} {i === 0 ? 'text-foreground' : 'text-foreground/80'}"
                  onclick={openDestPicker}
                >
                  {#if i === 0}<Icon name="layers" class="size-3 shrink-0 text-muted-foreground" />{/if}
                  <span class="min-w-0 truncate">{d.title}</span>
                </button>
              </Tooltip>
            {/each}
          {:else}
            <Tooltip
              label={copyPlain("sidebar.composer.choose_dest_title")}
              shortcut="⌃T"
              side="top"
              align="start"
              class="min-w-0 shrink"
            >
              <button
                type="button"
                class="ui-trim inline-flex h-7 min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-pod-control px-2 text-muted-foreground transition-colors hover:bg-(--color-pod-hover) hover:text-foreground"
                onclick={openDestPicker}
              >
                <Icon name="inbox" class="size-3 shrink-0" />
                <span class="min-w-0 truncate"><Copy id="sidebar.composer.no_thread" /></span>
              </button>
            </Tooltip>
          {/if}

          <Tooltip label={copyPlain("sidebar.composer.mention_hint")} shortcut="#" side="top" align="start">
            <button
              type="button"
              onmousedown={keepTyping}
              aria-label={copyPlain("sidebar.composer.mention_hint")}
              class="inline-flex size-7 shrink-0 items-center justify-center rounded-pod-control text-muted-foreground transition-colors hover:bg-(--color-pod-hover) hover:text-foreground"
              onclick={insertHash}
            >
              <Icon name="hash" class="size-3.5" />
            </button>
          </Tooltip>
        </div>

        <div class="flex shrink-0 items-center gap-1">
          {#if editing.plain && (ui.editing !== null || ui.composerFocused)}
            <Tooltip label={copyPlain("sidebar.mode.plain_title")} side="top">
              <span
                class="ui-trim inline-flex h-7 items-center rounded-pod-control bg-(--color-pod-hover) px-2 text-3xs text-muted-foreground"
              >
                <span><Copy id="sidebar.mode.plain" /></span>
              </span>
            </Tooltip>
          {/if}

          {#if ui.windowFocused}
            <span
              class="ui-trim inline-flex h-7 shrink-0 items-center rounded-pod-control px-1.5 text-3xs font-semibold tracking-wider uppercase {modePillClass}"
            >
              <span><Copy id="sidebar.mode.badge" variant={mode} /></span>
            </span>
          {/if}

          <Tooltip label={copyPlain("sidebar.composer.save_title")} shortcut="⌘↵" side="top" align="end">
            <button
              type="button"
              onmousedown={keepTyping}
              disabled={!hasDraft}
              aria-label={copyPlain("sidebar.composer.save_title")}
              class="inline-flex size-7 shrink-0 items-center justify-center rounded-pod-control transition-all {hasDraft
                ? 'surface-pod-active cursor-pointer'
                : 'bg-(--color-pod-hover) text-muted-foreground opacity-45'}"
              onclick={submitClick}
            >
              <Icon name="arrow-up" class="size-3.5" strokeWidth={2.2} />
            </button>
          </Tooltip>
        </div>
      </div>
    {/if}
  </div>
</footer>
