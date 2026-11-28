<script lang="ts">
  import ArrowLeft from "@lucide/svelte/icons/arrow-left";

  import { Button } from "../lib/components/ui/button";
  import { copy, plain } from "../lib/copy";
  import { cn } from "../lib/utils";
  import SidebarToggleButton from "./SidebarToggleButton.svelte";
  import Text from "./Text.svelte";

  const {
    phase,
    onExit,
  }: {
    phase: string;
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
    <span
      class="flex shrink-0 items-center gap-1.5 text-[0.625rem] whitespace-nowrap text-muted-foreground"
      title={plain(copy("agents.sidebar.connection", { phase }))}
    >
      <span class={cn("size-1.5", phase === "connected" ? "bg-emerald-500" : "animate-pulse bg-amber-500")}></span>
      <!-- Only a problem is worth the words; connected is the dot alone. -->
      {#if phase !== "connected"}{phase}{/if}
    </span>
    <SidebarToggleButton />
  </div>
</header>
