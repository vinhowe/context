<script lang="ts">
  // A thread row's name (Entry.svelte; its bullet is Bullet.svelte), wrapped as any point is:
  // double-click goes in.
  import type { Entry, Id } from "$shared/model";
  import { tally } from "./tally";

  const { entry, title, tone, onjump }: { entry: Entry; title: string; tone: string; onjump: (id: Id) => void } =
    $props();
</script>

<button
  class="min-w-0 flex-1 text-left font-body break-words hover:underline {tone}"
  title="Enter to go in"
  use:tally={["row.enter", "dblclick"]}
  ondblclick={(e) => {
    e.stopPropagation();
    onjump(entry.id);
  }}>{title}</button
>
