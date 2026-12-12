<script lang="ts">
  // The `[[` picker under an editor (linkpick.svelte.ts): entries found by what they say, each with
  // where it lives and when it was written, so two that say the same are told apart.
  import { Copy } from "@context/dev-review";
  import { FloatingSurface } from "@context/ui";
  import { nameFont } from "./namefont";
  import { place } from "./pickerplace";
  import type { EditorView } from "@codemirror/view";
  import { linkPick, takeLink } from "./linkpick.svelte";
  import { plainTitleOf, UNMASKED } from "./refchips";
  import { store } from "./store.svelte";
  import { stamp } from "./time";
  import { view } from "./view.svelte";
  import Keys from "./Keys.svelte";

  // (Above the entry box, at the window's foot; under any other editor.)
  const { editor, above = false }: { editor: EditorView; above?: boolean } = $props();
  const here = $derived(linkPick.editor === editor && !!linkPick.at);
</script>

{#if here}
  <div use:place={above} class="absolute inset-x-0 z-20">
    <FloatingSurface kind="menu" class="overflow-hidden">
      {#each linkPick.items as found, i (found.entry.id)}
        <!-- svelte-ignore a11y_no_static_element_interactions (keyboard selection stays in the editor input while mousedown picks without stealing focus) -->
        <div
          class="flex min-h-7 items-center gap-1.5 rounded-control px-2 py-1 transition-colors {i === linkPick.sel
            ? 'bg-pod-hover text-foreground'
            : 'text-foreground/80 hover:bg-pod-hover'}"
          onmousedown={(e) => {
            e.preventDefault();
            takeLink(found);
          }}
        >
          <span
            class="min-w-0 flex-1 truncate {nameFont(found.entry)} {found.entry.crossed
              ? 'line-through text-muted-foreground'
              : ''}"
          >
            {plainTitleOf(store.model, found.entry, view.hidden.has(found.entry.id) ? UNMASKED : view.hidden)}
          </span>
          <span class="flex shrink-0 items-center gap-1 text-3xs text-muted-foreground/80">
            {#if found.thread}<span class="max-w-28 truncate rounded-sm bg-muted px-1 {nameFont(found.thread)}">
                {plainTitleOf(store.model, found.thread, view.hidden.has(found.entry.id) ? UNMASKED : view.hidden)}
              </span>{/if}{stamp(found.entry.createdAt)}
          </span>
        </div>
      {:else}
        <div class="px-2 py-1 text-xs text-muted-foreground/70"><Copy id="sidebar.link_picker.no_matches" /></div>
      {/each}
      <div
        class="mt-1 flex items-center gap-1 border-t border-pod-border px-2 pt-1.5 pb-1 text-2xs text-muted-foreground/70"
      >
        <Keys keys="↵" class="h-3.5" /><Copy id="sidebar.link_picker.link" />
      </div>
    </FloatingSurface>
  </div>
{/if}
