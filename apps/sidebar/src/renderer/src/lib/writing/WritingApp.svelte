<script lang="ts">
  // A writing window: one entry, at length, in its own window (main/writing.ts). The same editor
  // as the sidebar's (live preview, vim, :plain), in larger type, with the entry's threads and
  // stance above it. It saves as you pause, when it loses the keyboard, and as it closes
  // (saving.svelte.ts); :w saves now, :q closes. An entry it was opened empty for (from the entry
  // box) and still is when it closes goes.
  import { onMount, untrack } from "svelte";
  import { stanceOf, titleOf } from "$shared/model";
  import * as act from "../actions";
  import { createEditor } from "../editor";
  import { STANCE_TONE } from "../stance";
  import { store } from "../store.svelte";
  import { track } from "../track";
  import { isEmpty, saving } from "./saving.svelte";

  const { entry }: { entry: string } = $props();

  let el: HTMLDivElement;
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

  $effect(() => {
    document.title = current ? titleOf(current) || "Writing" : "Writing";
  });
  // Saved elsewhere (another device, the sidebar): come in, or ask. Only a new fact asks (not
  // this window's own saving, which would take the log's older text for a change).
  $effect(() => {
    track(store.rev);
    const t = store.model.get(entry)?.text;
    if (t !== undefined)
      untrack(() => {
        saving.heard(t);
      });
  });

  /** Closing (⌘W, the close button, :q): save, drop an entry still empty, then go. */
  async function close(): Promise<void> {
    await saving.save();
    if (isEmpty(entry)) await act.deleteEntry(entry, "empty draft");
    window.sidebar.writingClosable();
  }

  onMount(() => {
    void store.init().then(() => {
      const saved = store.model.get(entry)?.text ?? "";
      // What was typed here and not saved yet when the app last quit (saving.svelte.ts).
      const text = saving.unsaved(entry) ?? saved;
      const view = createEditor(el, {
        doc: text,
        placeholder: "Write…",
        insert: "end",
        hooks: {
          submit: () => void saving.save(),
          leave: () => undefined,
          discard: () => void close(),
          // ⌘↵: done, as in the entry box: saved, and the window closes (:w only saves).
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
      view.focus();
    });
    window.sidebar.onWritingClose(() => void close());
    const save = () => void saving.save();
    window.addEventListener("blur", save);
    window.addEventListener("beforeunload", save);
    return () => {
      window.removeEventListener("blur", save);
      window.removeEventListener("beforeunload", save);
    };
  });
</script>

<div class="flex h-screen flex-col bg-background text-foreground">
  <!-- The window's frame: dragged from here, its buttons at the left (main/writing.ts). -->
  <header
    class="drag flex h-10 shrink-0 items-center gap-1.5 overflow-hidden border-b border-border pr-4 pl-20 text-[0.6875rem] whitespace-nowrap text-muted-foreground"
  >
    <span class="min-w-0 truncate font-medium text-foreground/80">{current ? titleOf(current) : ""}</span>
    {#each threads as t (t)}<span class="max-w-40 min-w-0 truncate rounded-sm bg-muted px-1">{t}</span>{:else}<span
        class="shrink-0">in no thread</span
      >{/each}
    {#if stance}<span class="shrink-0 rounded-sm px-1 tabular-nums {STANCE_TONE[stance]}">{stance}</span>{/if}
    <span class="flex-1"></span>
    <span class="shrink-0 tabular-nums">{saving.dirty ? "not saved yet" : "saved"}</span>
  </header>
  {#if saving.elsewhere !== null}
    <div
      class="flex shrink-0 items-center gap-2 bg-amber-500/10 px-4 py-1.5 text-[0.6875rem] whitespace-nowrap text-amber-700 dark:text-amber-400"
    >
      <span class="min-w-0 flex-1 truncate">Changed elsewhere while you were typing here.</span>
      <button class="rounded-sm px-1 hover:bg-amber-500/20" onclick={() => saving.resolve(true)}>Take that</button>
      <button class="rounded-sm px-1 hover:bg-amber-500/20" onclick={() => saving.resolve(false)}>Keep mine</button>
    </div>
  {/if}
  <main class="writing min-h-0 flex-1 overflow-y-auto px-8 py-6">
    <div bind:this={el} class="mx-auto max-w-[38rem]"></div>
  </main>
</div>

<style>
  .drag {
    -webkit-app-region: drag;
    user-select: none;
  }
  /* Larger type for writing at length (the editor's own is the sidebar's 12px). */
  .writing :global(.cm-editor) {
    font-size: 15px;
  }
</style>
