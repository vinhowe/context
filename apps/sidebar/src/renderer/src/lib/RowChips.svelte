<script lang="ts">
  // What # has said for a row being written (rowchoices.ts), under it: its stance, a pin, on
  // today (extra threads render above the row via CrossPosts.svelte, matching saved entries).
  import { Copy } from "@context/dev-review";
  import { STANCE_TONE } from "./stance";
  import type { RowChoices } from "./ui.svelte";

  const { choices }: { choices: RowChoices } = $props();
  const hasAny = $derived(!!choices.stance || choices.pin !== null || choices.today);
</script>

{#if hasAny}
  <div class="mt-0.5 flex flex-wrap items-center gap-1 text-[0.625rem] text-muted-foreground">
    {#if choices.stance}<span class="rounded-sm px-1 {STANCE_TONE[choices.stance]}">
        <Copy id="sidebar.composer.stance_chip" params={{ stance: choices.stance }} />
      </span>{/if}
    {#if choices.pin !== null}<span class="rounded-sm bg-muted px-1">
        <Copy id="sidebar.composer.pin_chip" variant="here" params={{ term: choices.pin }} />
      </span>{/if}
    {#if choices.today}<span class="rounded-sm bg-muted px-1"><Copy id="sidebar.composer.on_today" /></span>{/if}
  </div>
{/if}
