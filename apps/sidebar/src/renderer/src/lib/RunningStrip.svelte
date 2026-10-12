<script lang="ts">
  // What's running (started here with r, or on the phone), in view wherever you are, as on the
  // phone's Lock Screen: each with until when it would end and a bar filling toward it, or how far
  // past what was said it's run, in amber. A click goes into it; r on its row stops it.
  import Play from "@lucide/svelte/icons/play";
  import { clock, duration } from "$shared/daytime";
  import { runningOn } from "./running";
  import { store } from "./store.svelte";
  import { track } from "./track";
  import { ui } from "./ui.svelte";
  import { switchTo, view } from "./view.svelte";

  const rows = $derived.by(() => {
    track(store.rev);
    return runningOn(store.model, view.today, ui.now);
  });

  const filled = (r: { from: number; end: number; now: number }): number =>
    r.end > r.from ? Math.min(100, Math.max(0, ((r.now - r.from) / (r.end - r.from)) * 100)) : 100;
</script>

{#if rows.length}
  <div class="flex flex-col gap-1 border-b border-border/60 px-2 py-1.5" data-running>
    {#each rows as r (r.entry)}
      <button
        type="button"
        class="flex w-full flex-col gap-0.5 rounded-sm text-left hover:bg-muted/60"
        title="Running: go into it (r on its row stops it)"
        onclick={() => switchTo(r.entry)}
      >
        <span class="flex w-full items-center gap-1.5 text-xs">
          <Play class="size-3 shrink-0 text-emerald-600 dark:text-emerald-400" />
          <span class="truncate font-medium text-foreground/90">{r.title}</span>
          <span
            class="ml-auto shrink-0 tabular-nums font-medium {r.over
              ? 'text-amber-600 dark:text-amber-400'
              : 'text-foreground/70'}"
            >{!r.counted ? "running" : r.over ? `${duration(r.over)} over` : `until ${clock(r.end)}`}</span
          >
        </span>
        {#if r.counted && !r.over}
          <span class="h-0.5 w-full overflow-hidden rounded-full bg-muted">
            <span class="block h-full bg-emerald-500/70" style="width: {filled(r)}%"></span>
          </span>
        {/if}
      </button>
    {/each}
  </div>
{/if}
