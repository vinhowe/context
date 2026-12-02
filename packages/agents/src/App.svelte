<script lang="ts">
  import { DevOverlay, setCopyStore } from "@context/dev-review";

  import AgentsView from "./AgentsView.svelte";
  import { copyStore } from "./lib/copy";
  import { defaultBuildBranch, defaultBuildCommit, defaultBuildDirty } from "./lib/issues-helpers";

  setCopyStore(copyStore);
  const buildCommit = defaultBuildCommit();
  const buildBranch = defaultBuildBranch();
  const buildDirty = defaultBuildDirty();
</script>

<AgentsView {copyStore} {buildCommit} />
{#if import.meta.env.DEV}<DevOverlay
    app="agents"
    branch={buildBranch}
    commit={buildCommit}
    dirty={buildDirty}
    anchor="bottom-right"
    offset={{ x: 16, y: 56 }}
  />{/if}
