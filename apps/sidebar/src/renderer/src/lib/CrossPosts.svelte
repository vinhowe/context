<script lang="ts">
  // Cross-post attribution above a row: names the other threads an entry is filed in, styled as a
  // quiet separate parent row with a Lucide cross-post icon in the bullet column so the entry sits
  // nested one level beneath it. Used by Entry.svelte (saved rows) and NewRow.svelte (in-place
  // writing with #thread).
  import type { Id } from "$shared/model";
  import Repeat2 from "@lucide/svelte/icons/repeat-2";
  import { copyPlain } from "./copy";
  import GutterMark from "./GutterMark.svelte";
  import GutterRow from "./GutterRow.svelte";
  import { nameFontOf } from "./namefont";
  import { used } from "./usage";

  export interface CrossPost {
    id: Id;
    title: string;
  }

  const {
    threads,
    depth = 0,
    selected = false,
    onjump,
  }: {
    threads: readonly CrossPost[];
    depth?: number;
    selected?: boolean;
    onjump?: (thread: Id) => void;
  } = $props();

  const firstFont = $derived(threads[0] ? nameFontOf(threads[0].id) : "font-plain");
</script>

{#if threads.length}
  <div
    data-cross-posts
    class="flex items-start gap-1 pt-1 pr-1.5 pb-px pl-0.5 text-2xs {selected
      ? 'text-foreground/75'
      : 'text-muted-foreground'}"
  >
    <GutterRow {depth}>
      {#snippet mark()}
        <GutterMark font={firstFont} ariaHidden>
          <Repeat2 class="size-3 shrink-0" strokeWidth={2} />
        </GutterMark>
      {/snippet}
      <div class="flex min-w-0 flex-wrap items-baseline gap-x-1 gap-y-0.5">
        {#each threads as t, i (t.id)}
          <span class="inline-flex min-w-0 max-w-44 items-baseline">
            {#if onjump}
              <button
                type="button"
                class="min-w-0 overflow-clip text-ellipsis whitespace-nowrap font-medium transition-colors {nameFontOf(
                  t.id,
                )} decoration-muted-foreground/50 underline-offset-2 hover:text-foreground hover:underline"
                title={copyPlain("sidebar.entry.in_thread_title", { title: t.title }, "filed")}
                onclick={(e) => {
                  e.stopPropagation();
                  used("click.also-in", "click");
                  onjump(t.id);
                }}
              >
                {t.title}
              </button>
            {:else}
              <span class="min-w-0 overflow-clip text-ellipsis whitespace-nowrap font-medium {nameFontOf(t.id)}">
                {t.title}
              </span>
            {/if}{#if i < threads.length - 1}<span class="text-muted-foreground/50">,</span>{/if}
          </span>
        {/each}
      </div>
    </GutterRow>
  </div>
{/if}
