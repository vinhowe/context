<script lang="ts">
  import { DevOverlay, setCopyStore } from "@context/dev-review";

  import AgentsView from "./AgentsView.svelte";
  import { copyStore } from "./lib/copy";

  setCopyStore(copyStore);
</script>

<AgentsView {copyStore} />
{#if import.meta.env.DEV}<DevOverlay app="agents" anchor="bottom-right" offset={{ x: 16, y: 56 }} />{/if}
