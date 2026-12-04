<script lang="ts">
  import { FloatingSurface, Icon } from "@context/ui";
  // :names (naming.ts): each thread with no name said, by its first line, checked where that line
  // is its name. j k move, x or Space checks, ↵ says the names checked (one undo), Esc or q leaves
  // with nothing said.
  import { Copy } from "@context/dev-review";
  import { untrack } from "svelte";
  import { SvelteSet } from "svelte/reactivity";
  import { copyPlain } from "./copy";
  import { perform } from "./history";
  import { namesFor, unnamed } from "./naming";
  import { store } from "./store.svelte";
  import { closeOverlay, flash } from "./ui.svelte";

  const rows = untrack(() => unnamed(store.model));
  const checked = new SvelteSet(rows.filter((r) => r.short).map((r) => r.id));
  let at = $state(0);
  let list: HTMLElement | undefined = $state();

  function toggle(i: number): void {
    const r = rows[i];
    if (!r) return;
    if (!checked.delete(r.id)) checked.add(r.id);
  }

  async function apply(): Promise<void> {
    const drafts = namesFor(rows, checked);
    closeOverlay();
    if (!drafts.length) return;
    await perform("names", drafts);
    flash(copyPlain("sidebar.names.flashed", { count: drafts.length }));
  }

  function move(to: number): void {
    at = Math.max(0, Math.min(rows.length - 1, to));
    list?.querySelector(`[data-row="${String(at)}"]`)?.scrollIntoView({ block: "nearest" });
  }

  function onkeydown(e: KeyboardEvent): void {
    const keys: Record<string, () => void> = {
      j: () => move(at + 1),
      ArrowDown: () => move(at + 1),
      k: () => move(at - 1),
      ArrowUp: () => move(at - 1),
      x: () => toggle(at),
      " ": () => toggle(at),
      Enter: () => void apply(),
      Escape: closeOverlay,
      q: closeOverlay,
    };
    const run = keys[e.key];
    if (!run || e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    run();
  }
</script>

<svelte:window {onkeydown} />

<FloatingSurface kind="menu" class="flex max-h-full flex-col">
  <div class="mb-1 px-2 pt-1 text-xs text-muted-foreground"><Copy id="sidebar.names.prompt" /></div>
  {#if !rows.length}
    <div class="px-2 py-1 text-xs text-muted-foreground"><Copy id="sidebar.names.empty" /></div>
  {/if}
  <div bind:this={list} class="scroll-quiet min-h-0 overflow-y-auto">
    {#each rows as r, i (r.id)}
      <button
        type="button"
        data-row={i}
        class={[
          "flex min-h-7 w-full items-center gap-1.5 rounded-control px-2 py-1 text-left text-xs/snug transition-colors hover:bg-pod-hover",
          i === at && "bg-pod-hover",
        ]}
        onclick={() => {
          at = i;
          toggle(i);
        }}
      >
        <span class="flex size-3 shrink-0 items-center justify-center rounded-sm border">
          {#if checked.has(r.id)}<Icon name="check" class="size-2.5" />{/if}
        </span>
        <span class={checked.has(r.id) ? "font-medium" : "text-muted-foreground"}>{r.line}</span>
      </button>
    {/each}
  </div>
  <div class="mt-1 px-2 pb-1 text-[0.625rem] text-muted-foreground">
    <Copy id="sidebar.names.footer" params={{ check: "x", name: "↵", leave: "Esc" }} />
  </div>
</FloatingSurface>
