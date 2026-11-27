<script lang="ts">
  import { Copy } from "@context/dev-review";

  import type { Text } from "../lib/copy";

  /** Data as it is, or catalog copy in its draft or approved type. */
  const { text }: { text: Text } = $props();
</script>

{#if typeof text === "string"}{text}{:else}<Copy id={text.copy} params={text.params} variant={text.variant} />{/if}
