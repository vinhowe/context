<script lang="ts">
  // Cross-post attribution above a row: names the other threads an entry is filed in, styled as a
  // quiet separate parent row with a Lucide cross-post icon in the bullet column so the entry sits
  // nested one level beneath it. Used by Entry.svelte (saved rows) and NewRow.svelte (in-place
  // writing with #thread).
  import type { Id } from "$shared/model";
  import Repeat2 from "@lucide/svelte/icons/repeat-2";
  import { copyPlain } from "./copy";
  import { INDENT } from "./indent";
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
</script>

{#if threads.length}
  <div
    data-cross-posts
    class="flex items-start gap-1 pt-1 pr-1.5 pb-px pl-0.5 text-[0.6875rem] leading-4 {selected
      ? 'text-foreground/75'
      : 'text-muted-foreground'}"
  >
    <div class="flex min-w-0 flex-1 items-start gap-1" style:padding-left="{depth * INDENT}px">
      <span
        class="flex h-4 w-3 shrink-0 items-center justify-center {selected
          ? 'text-foreground/55'
          : 'text-muted-foreground/70'}"
        aria-hidden="true"
      >
        <Repeat2 class="relative -top-[0.5px] size-3" strokeWidth={1.75} />
      </span>
      <div class="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-1 gap-y-0.5">
        {#each threads as t, i (t.id)}
          <span class="inline-flex min-w-0 max-w-44 items-baseline">
            {#if onjump}
              <button
                type="button"
                class="min-w-0 truncate font-medium transition-colors {nameFontOf(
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
              <span class="min-w-0 truncate font-medium {nameFontOf(t.id)}">{t.title}</span>
            {/if}{#if i < threads.length - 1}<span class="text-muted-foreground/50">,</span>{/if}
          </span>
        {/each}
      </div>
    </div>
  </div>
{/if}
