<script lang="ts">
  import type { Snippet } from "svelte";

  import { nav } from "../keys/nav.svelte";
  import { Button, Icon, Kbd } from "@context/ui";
  import { copy } from "../lib/copy";
  import { issuesStore } from "../lib/issues.svelte";
  import { route } from "../lib/route.svelte";
  import type { AgentSurfaceIntent } from "../lib/types";
  import Text from "./Text.svelte";

  const {
    hasOutliner = false,
    hasCanvas = false,
    stageActive = false,
    activeSurface = null,
    extra,
  }: {
    hasOutliner?: boolean | undefined;
    hasCanvas?: boolean | undefined;
    stageActive?: boolean | undefined;
    activeSurface?: AgentSurfaceIntent | null | undefined;
    extra?: Snippet | undefined;
  } = $props();

  const outlinerActive = $derived(stageActive ? activeSurface?.kind === "outliner" : route.current.view === "outliner");
  const canvasActive = $derived(stageActive ? activeSurface?.kind === "canvas" : route.current.view === "canvas");
</script>

<div class="flex flex-col gap-1.5 p-2">
  <Button
    variant={route.current.view === "new" ? "secondary" : "outline"}
    size="sm"
    class="w-full justify-between"
    tabindex={-1}
    aria-current={route.current.view === "new" ? "page" : undefined}
    data-action="new-thread"
    onclick={() => nav.run("newThread", 1)}
  >
    <span class="flex items-center gap-1.5"><Icon name="plus" /><Text text={copy("agents.sidebar.new_thread")} /></span>
    <Kbd>gn</Kbd>
  </Button>
  <Button
    variant={route.current.view === "issues" ? "secondary" : "ghost"}
    size="sm"
    class="w-full justify-between"
    tabindex={-1}
    aria-current={route.current.view === "issues" ? "page" : undefined}
    data-action="go-issues"
    onclick={() => nav.run("goIssues", 1)}
  >
    <span class="flex items-center gap-1.5">
      <Icon name="list-checks" />
      <span><Text text={copy("agents.region.issues")} /></span>
      {#if issuesStore.verify.length > 0}
        <span class="rounded bg-warning/15 px-1 font-mono text-3xs text-warning">
          {issuesStore.verify.length}v
        </span>
      {/if}
      {#if issuesStore.ready.length > 0}
        <span class="font-mono text-3xs text-muted-foreground">{issuesStore.ready.length}</span>
      {/if}
    </span>
    <Kbd>gi</Kbd>
  </Button>
  {#if hasOutliner}
    <Button
      variant={outlinerActive ? "secondary" : "ghost"}
      size="sm"
      class="w-full justify-between"
      tabindex={-1}
      aria-current={outlinerActive ? "page" : undefined}
      data-action="go-outliner"
      onclick={() => nav.run("goOutliner", 1)}
    >
      <span class="flex items-center gap-1.5">
        <Icon name="list-tree" />
        <span><Text text={copy("agents.region.outliner")} /></span>
      </span>
      <Kbd>go</Kbd>
    </Button>
  {/if}
  {#if hasCanvas}
    <Button
      variant={canvasActive ? "secondary" : "ghost"}
      size="sm"
      class="w-full justify-between"
      tabindex={-1}
      aria-current={canvasActive ? "page" : undefined}
      data-action="go-canvas"
      onclick={() => nav.run("goCanvas", 1)}
    >
      <span class="flex items-center gap-1.5">
        <Icon name="pen" />
        <span><Text text={copy("agents.region.canvas")} /></span>
      </span>
      <Kbd>gc</Kbd>
    </Button>
  {/if}
  {@render extra?.()}
</div>
