<script lang="ts">
  import { onMount } from "svelte";
  import { rows, standalone, mockRows, putRow } from "@note-agent/widget";

  // Standalone (no host): feed fixtures so the widget runs in a plain browser tab.
  onMount(() => {
    if (standalone)
      mockRows([
        { id: 1, label: "first" },
        { id: 2, label: "second" },
      ]);
  });
</script>

<div class="p-4">
  <h1 class="text-[15px] font-semibold text-neutral-100">hello — a vault app</h1>
  <ul class="mt-3 space-y-1.5">
    {#each $rows as r (r.id)}
      <li class="flex items-center gap-2 text-[14px] text-neutral-300">
        <span>{String(r.label)}</span>
        <button
          onclick={() => {
            putRow({ ...r, label: `${String(r.label)}!` });
          }}
          class="rounded-md bg-white/10 px-2 py-0.5 text-[12px] text-neutral-200 hover:bg-white/20"
        >
          bump
        </button>
      </li>
    {/each}
  </ul>
</div>
