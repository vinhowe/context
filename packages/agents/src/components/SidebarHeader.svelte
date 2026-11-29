<script lang="ts">
  import ArrowLeft from "@lucide/svelte/icons/arrow-left";

  import { Button } from "../lib/components/ui/button";
  import { copy, plain } from "../lib/copy";
  import ConnectionDot from "./ConnectionDot.svelte";
  import SidebarToggleButton from "./SidebarToggleButton.svelte";
  import Text from "./Text.svelte";

  const {
    onExit,
  }: {
    onExit?: (() => void) | undefined;
  } = $props();
</script>

<header
  class="drag-region topbar-leading-inset flex h-(--topbar-height) shrink-0 items-center justify-between gap-2 border-b pr-2"
>
  <div class="flex min-w-0 items-center gap-1.5">
    {#if onExit}
      <Button
        variant="ghost"
        size="icon-xs"
        tabindex={-1}
        title={plain(copy("agents.keys.exit"))}
        data-action="exit-agents"
        onclick={onExit}
      >
        <ArrowLeft />
      </Button>
    {/if}
    <span class="truncate text-xs font-semibold tracking-tight whitespace-nowrap">
      <Text text={copy("agents.app.title")} />
    </span>
  </div>
  <div class="flex shrink-0 items-center gap-1.5">
    <ConnectionDot />
    <SidebarToggleButton />
  </div>
</header>
