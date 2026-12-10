<script lang="ts">
  import type { Snippet } from "svelte";

  import { nav } from "../keys/nav.svelte";
  import { Button, Icon, Kbd } from "@context/ui";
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
  <Button
    variant={route.current.view === "providers" ? "secondary" : "ghost"}
    size="sm"
    class="w-full justify-between"
    tabindex={-1}
    aria-current={route.current.view === "providers" ? "page" : undefined}
    data-action="go-providers"
    onclick={() => nav.run("goProviders", 1)}
  >
    <span class="flex items-center gap-1.5">
      <Icon name="settings" />
      <span><Text text={copy("agents.region.providers")} /></span>
    </span>
    <Kbd>gp</Kbd>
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
        <Icon name="list-tree" />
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
        <Icon name="pen" />
        <span><Text text={copy("agents.region.canvas")} /></span>
      </span>
      <Kbd>gc</Kbd>
    </Button>
  {/if}
  {@render extra?.()}
</div>
