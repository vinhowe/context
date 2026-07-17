<script>
  import { onMount } from "svelte";
  import { rows, standalone, mockRows, putRow } from "@note-agent/widget";

  // Standalone (no host): feed fixtures so the widget runs in a plain browser tab.
  onMount(() => {
    if (standalone) mockRows([{ id: 1, label: "first" }, { id: 2, label: "second" }]);
  });
</script>

<h1>hello — a vault app</h1>
<ul>
  {#each $rows as r (r.id)}
    <li>
      {r.label}
      <button onclick={() => putRow({ ...r, label: r.label + "!" })}>bump</button>
    </li>
  {/each}
</ul>

<style>
  h1 { font: 600 15px system-ui; }
  ul { padding-left: 1rem; }
</style>
