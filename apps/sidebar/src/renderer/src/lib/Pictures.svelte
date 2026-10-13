<script lang="ts">
  // An entry's pictures under it, whole, each up to the row's width (a double click opens one).
  import { assetName } from "@note-agent/hub/protocol";
  import type { Attachment } from "$shared/events";
  import { tally } from "./tally";

  const { attachments }: { attachments: readonly Attachment[] } = $props();
</script>

{#each attachments as a (a.sha)}
  <img
    src="asset://{assetName(a)}"
    alt=""
    class="mt-1 max-h-60 max-w-full rounded-sm border border-border object-contain"
    use:tally={["open.image", "dblclick"]}
    ondblclick={() => window.sidebar.openAsset(assetName(a))}
  />
{/each}
