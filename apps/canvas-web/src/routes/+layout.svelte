<script lang="ts">
  import { DevOverlay, setCopyStore } from "@context/dev-review";
  import type { Snippet } from "svelte";
  import { copyStore } from "$lib/copy/store.svelte";
  import "../app.css";

  const { children }: { children: Snippet } = $props();

  setCopyStore(copyStore);
</script>

{@render children()}

{#if import.meta.env.DEV}
  <DevOverlay app="canvas" />
{/if}
