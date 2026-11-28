<script lang="ts">
  import { DevOverlay, setCopyStore } from "@context/dev-review";

  import AgentsView from "./AgentsView.svelte";
  import { copyStore } from "./lib/copy";
  import { defaultBuildCommit } from "./lib/issues-helpers";

  setCopyStore(copyStore);
  const buildCommit = defaultBuildCommit();
</script>

<AgentsView {copyStore} {buildCommit} />
{#if import.meta.env.DEV}<DevOverlay
    app="agents"
    commit={buildCommit}
    anchor="bottom-right"
    offset={{ x: 16, y: 56 }}
  />{/if}
