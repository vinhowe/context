<script lang="ts">
  // Context's side panel, in three equal panes: Reading, Scrolling (with a box that writes into it)
  // and Pinned, styled as the sidebar is (its stylesheet, rows and pinned cards).
  import { newId } from "$shared/ids";
  import { dayOf } from "$shared/plan";
  import { track } from "$lib/track";
  import { feed, live, model } from "./live.svelte";
  import { pins, threadNamed, threadRows } from "./panes";
  import Pane from "./Pane.svelte";
  import PinCard from "./PinCard.svelte";
  import Row from "./Row.svelte";

  const view = $derived.by(() => {
    track(live.rev);
    const m = model();
    return { m, reading: threadRows(m, "reading", true), scrolling: threadRows(m, "scrolling", false), pins: pins(m) };
  });
  const today = $derived(dayOf(Date.now()));

  let text = $state("");
  let sending = $state(false);
  let failed = $state(false);
  let list = $state<HTMLElement>();

  /** The box's words, as an entry in "scrolling". */
  async function post(): Promise<void> {
    const thread = threadNamed(model(), "scrolling");
    const words = text.trim();
    if (!thread || !words || sending) return;
    sending = true;
    const entry = newId();
    try {
      await feed.write([
        { type: "create", data: { entry, text: words } },
        { type: "file", data: { entry, thread: thread.id } },
      ]);
      text = "";
      failed = false;
    } catch {
      failed = true;
    } finally {
      sending = false;
    }
  }

  // The newest note in view as they come.
  $effect(() => {
    track(view.scrolling?.length);
    if (list) list.scrollTop = list.scrollHeight;
  });
</script>

{#snippet empty(words: string)}<div class="px-1.5 py-0.5 text-muted-foreground">{words}</div>{/snippet}

<div class="flex h-full flex-col bg-sidebar text-xs/relaxed text-sidebar-foreground">
  <Pane name="Reading">
    {#if !view.reading}{@render empty('No thread called "reading"')}{:else if !view.reading.length}{@render empty(
        "Nothing in it yet",
      )}{/if}
    {#each view.reading ?? [] as r (r.entry.id)}<Row entry={r.entry} depth={r.depth} thread={r.thread} />{/each}
  </Pane>
  <Pane name="Scrolling">
    <div bind:this={list}>
      {#if !view.scrolling}{@render empty(
          'No thread called "scrolling"',
        )}{:else if !view.scrolling.length}{@render empty("Nothing yet: write what you're here for")}{/if}
      {#each view.scrolling ?? [] as r (r.entry.id)}<Row entry={r.entry} thread={r.thread} />{/each}
    </div>
    {#snippet end()}
      <textarea
        class="mx-1.5 mb-1.5 resize-none rounded-md border border-input bg-transparent px-2 py-1 outline-none placeholder:text-muted-foreground focus:border-ring"
        rows="2"
        placeholder={failed ? "Couldn't reach the threads log: try again" : "Write something"}
        bind:value={text}
        disabled={sending}
        onkeydown={(e) => {
          if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
          e.preventDefault();
          void post();
        }}></textarea>
    {/snippet}
  </Pane>
  <Pane name="Pinned">
    <div class="flex flex-col gap-1 px-1 pt-0.5 text-xs">
      {#if !view.pins.length}{@render empty("Nothing pinned")}{/if}
      {#each view.pins as p (`${p.thread ?? ""} ${p.entry}`)}<PinCard m={view.m} pin={p} {today} />{/each}
    </div>
  </Pane>
</div>
