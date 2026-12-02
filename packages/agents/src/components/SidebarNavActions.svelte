<script lang="ts">
  import type { Snippet } from "svelte";
  import ListChecks from "@lucide/svelte/icons/list-checks";
  import ListTree from "@lucide/svelte/icons/list-tree";
  import PenTool from "@lucide/svelte/icons/pen-tool";
  import Plus from "@lucide/svelte/icons/plus";

  import { nav } from "../keys/nav.svelte";
  import { Button } from "../lib/components/ui/button";
  import { Kbd } from "../lib/components/ui/kbd";
  import { copy } from "../lib/copy";
  import { issuesStore } from "../lib/issues.svelte";
  import { route } from "../lib/route.svelte";
  import Text from "./Text.svelte";

  const {
    hasOutliner = false,
    hasCanvas = false,
    extra,
  }: {
    hasOutliner?: boolean | undefined;
    hasCanvas?: boolean | undefined;
    extra?: Snippet | undefined;
  } = $props();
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
    <span class="flex items-center gap-1.5"><Plus /><Text text={copy("agents.sidebar.new_thread")} /></span>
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
      <ListChecks />
      <span><Text text={copy("agents.region.issues")} /></span>
      {#if issuesStore.verify.length > 0}
        <span class="rounded bg-amber-500/15 px-1 font-mono text-[0.625rem] text-amber-600 dark:text-amber-400">
          {issuesStore.verify.length}v
        </span>
      {/if}
      {#if issuesStore.ready.length > 0}
        <span class="font-mono text-[0.625rem] text-muted-foreground">{issuesStore.ready.length}</span>
      {/if}
    </span>
    <Kbd>gi</Kbd>
  </Button>
  {#if hasOutliner}
    <Button
      variant={route.current.view === "outliner" ? "secondary" : "ghost"}
      size="sm"
      class="w-full justify-between"
      tabindex={-1}
      aria-current={route.current.view === "outliner" ? "page" : undefined}
      data-action="go-outliner"
      onclick={() => nav.run("goOutliner", 1)}
    >
      <span class="flex items-center gap-1.5">
        <ListTree />
        <span><Text text={copy("agents.region.outliner")} /></span>
      </span>
      <Kbd>go</Kbd>
    </Button>
  {/if}
  {#if hasCanvas}
    <Button
      variant={route.current.view === "canvas" ? "secondary" : "ghost"}
      size="sm"
      class="w-full justify-between"
      tabindex={-1}
      aria-current={route.current.view === "canvas" ? "page" : undefined}
      data-action="go-canvas"
      onclick={() => nav.run("goCanvas", 1)}
    >
      <span class="flex items-center gap-1.5">
        <PenTool />
        <span><Text text={copy("agents.region.canvas")} /></span>
      </span>
      <Kbd>gc</Kbd>
    </Button>
  {/if}
  {@render extra?.()}
</div>
