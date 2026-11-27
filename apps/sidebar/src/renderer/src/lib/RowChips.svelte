<script lang="ts">
  // What # has said for a row being written (rowchoices.ts), under it, as the entry box shows
  // its draft's: the other threads it'll be in, its stance, a pin, on today. # again on a thread
  // or a stance takes it back.
  import { Copy } from "@context/dev-review";
  import { nameFontOf } from "./namefont";
  import { titleOf } from "$shared/model";
  import { STANCE_TONE } from "./stance";
  import { store } from "./store.svelte";
  import type { RowChoices } from "./ui.svelte";

  const { choices }: { choices: RowChoices } = $props();
</script>

<div class="mt-0.5 flex flex-wrap items-center gap-1 text-[0.625rem] text-muted-foreground">
  {#each choices.extra as id (id)}
    <span class="max-w-36 truncate rounded-sm bg-muted px-1 {nameFontOf(id)} text-foreground/80"
      >{titleOf(store.model.get(id))}</span
    >
  {/each}
  {#if choices.stance}<span class="rounded-sm px-1 {STANCE_TONE[choices.stance]}"
      ><Copy id="sidebar.composer.stance_chip" params={{ stance: choices.stance }} /></span
    >{/if}
  {#if choices.pin !== null}<span class="rounded-sm bg-muted px-1"
      ><Copy id="sidebar.composer.pin_chip" variant="here" params={{ term: choices.pin }} /></span
    >{/if}
  {#if choices.today}<span class="rounded-sm bg-muted px-1"><Copy id="sidebar.composer.on_today" /></span>{/if}
</div>
