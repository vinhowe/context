<script lang="ts">
  import { DevOverlay } from "@context/dev-review";
  import type { Snippet } from "svelte";
  import { copyStore } from "$lib/copy/store.svelte";
  import "../app.css";

  const { children }: { children: Snippet } = $props();
</script>

{@render children()}

{#if import.meta.env.DEV}
  <DevOverlay copy={copyStore} />
{/if}
