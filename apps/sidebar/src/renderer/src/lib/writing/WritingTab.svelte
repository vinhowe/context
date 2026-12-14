<script lang="ts">
  import { sidebar } from "$lib/ipc";
  // One tab of the writing window (WritingApp.svelte): an entry at length, the same editor as the
  // sidebar's (live preview, vim, :plain) in larger type, with its threads and stance above it.
  // Every tab stays made while it's open, hidden when it isn't in front, so each keeps its cursor
  // and undo. It saves as you pause, when the window loses the keyboard, and as the tab closes
  // (saving.svelte.ts); :w saves now, ⌘↵ (or :q!) closes the tab; gt and gT (vim's) go to the next
  // and previous tab. An entry it was opened empty for (from the entry box) and still is when it
  // closes goes.
  import { onMount, tick, untrack } from "svelte";
  import { Copy } from "@context/dev-review";
  import type { EditorView } from "@codemirror/view";
  import { stanceOf, titleOf } from "$shared/model";
  import * as act from "../actions";
  import { copyPlain } from "../copy";
  import { createEditor } from "../editor";
  import { STANCE_TONE } from "../stance";
  import { store } from "../store.svelte";
  import { track } from "../track";
  import { isEmpty, Saving } from "./saving.svelte";

  const {
    entry,
    active,
    ondirty,
    onclose,
  }: {
    entry: string;
    /** In front (the rest are hidden). */
    active: boolean;
    /** Typed and not saved yet, or saved (for its row's dot). */
    ondirty: (dirty: boolean) => void;
    /** How to close it (save, drop it if empty, and say it may go), or null on unmount. */
    onclose: (close: (() => Promise<void>) | null) => void;
  } = $props();

  const saving = new Saving();
  let el: HTMLDivElement;
  let view: EditorView | undefined;
  const current = $derived.by(() => {
    track(store.rev);
    return store.model.get(entry);
  });
  const threads = $derived.by(() => {
    track(store.rev);
    const e = current;
    return e ? [...e.filings.keys()].map((t) => titleOf(store.model.get(t))) : [];
  });
  const stance = $derived(current ? stanceOf(current) : undefined);

  // (Told outside the effect's tracking: the window's answer is a new callback, not news here.)
  $effect(() => {
    const d = saving.dirty;
    untrack(() => {
      ondirty(d);
    });
  });
  // In front again: the keyboard to its editor.
  $effect(() => {
    if (active) void tick().then(() => view?.focus());
  });
  // Saved elsewhere (another device, the sidebar): come in, or ask. Only a new fact asks (not
  // this tab's own saving, which would take the log's older text for a change).
  $effect(() => {
    track(store.rev);
    const t = store.model.get(entry)?.text;
    if (t !== undefined)
      untrack(() => {
        saving.heard(t);
      });
  });

  /** Closing (⌘W, its ×, ⌘↵, :q!): save, drop an entry still empty, then it goes. */
  async function close(): Promise<void> {
    await saving.save();
    if (isEmpty(entry)) await act.deleteEntry(entry, "empty draft");
    sidebar.writingTabClosed(entry);
  }

  onMount(() => {
    let disposed = false;
    onclose(close);
    void store.init().then(() => {
      if (disposed) return;
      const saved = store.model.get(entry)?.text ?? "";
      // What was typed here and not saved yet when the app last quit (saving.svelte.ts).
      const text = saving.unsaved(entry) ?? saved;
      view = createEditor(el, {
        doc: text,
        placeholder: copyPlain("sidebar.writing.placeholder"),
        insert: "end",
        hooks: {
          submit: () => void saving.save(),
          leave: () => undefined,
          discard: () => void close(),
          tab: (step) => {
            sidebar.writingTab({ step });
          },
          // ⌘↵: done, as in the entry box: saved, and the tab closes (:w only saves).
          keys: [
            {
              key: "Mod-Enter",
              run: () => {
                void close();
                return true;
              },
            },
          ],
          change: (t) => saving.typed(t),
        },
      });
      saving.start(view, entry, saved);
      if (text !== saved) saving.typed(text);
      if (active) view.focus();
    });
    const save = () => void saving.save();
    window.addEventListener("blur", save);
    window.addEventListener("beforeunload", save);
    return () => {
      disposed = true;
      onclose(null);
      window.removeEventListener("blur", save);
      window.removeEventListener("beforeunload", save);
      saving.dispose();
      view?.destroy();
      view = undefined;
    };
  });
</script>

<div class="h-full flex-col {active ? 'flex' : 'hidden'}">
  <!-- Its header: dragged from, as the window's frame. -->
  <header
    class="drag flex h-10 shrink-0 items-center gap-1.5 overflow-hidden border-b border-border px-4 text-2xs whitespace-nowrap text-muted-foreground"
  >
    <span class="min-w-0 truncate font-medium text-foreground/80">{current ? titleOf(current) : ""}</span>
    {#each threads as t (t)}<span class="max-w-40 min-w-0 truncate rounded-sm bg-muted px-1">{t}</span>{:else}<span
        class="shrink-0"
      >
        <Copy id="sidebar.writing.no_thread" />
      </span>{/each}
    {#if stance}<span class="shrink-0 rounded-sm px-1 tabular-nums {STANCE_TONE[stance]}">{stance}</span>{/if}
    <span class="flex-1"></span>
    <span class="shrink-0 tabular-nums">
      <Copy id="sidebar.writing.save_status" variant={saving.dirty ? "dirty" : "saved"} />
    </span>
  </header>
  {#if saving.elsewhere !== null}
    <div class="flex shrink-0 items-center gap-2 bg-warning/10 px-4 py-1.5 text-2xs whitespace-nowrap text-warning">
      <span class="min-w-0 flex-1 truncate"><Copy id="sidebar.writing.conflict" /></span>
      <button type="button" class="rounded-sm px-1 hover:bg-warning/20" onclick={() => saving.resolve(true)}>
        <Copy id="sidebar.writing.take_theirs" />
      </button>
      <button type="button" class="rounded-sm px-1 hover:bg-warning/20" onclick={() => saving.resolve(false)}>
        <Copy id="sidebar.writing.keep_mine" />
      </button>
    </div>
  {/if}
  <main class="writing min-h-0 flex-1 overflow-y-auto px-8 py-6">
    <div bind:this={el} class="mx-auto max-w-152"></div>
  </main>
</div>

<style>
  .drag {
    -webkit-app-region: drag;
    user-select: none;
  }
  /* Larger type and relaxed leading for wide-measure long-form writing (the sidebar uses 13px/1.45). */
  .writing :global(.cm-editor) {
    font-size: 15px;
  }
  .writing :global(.cm-scroller) {
    line-height: 1.625;
  }
</style>
