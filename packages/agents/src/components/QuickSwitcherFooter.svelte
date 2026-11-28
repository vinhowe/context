<script lang="ts">
  import CornerDownLeft from "@lucide/svelte/icons/corner-down-left";

  import { Kbd } from "../lib/components/ui/kbd";
  import { copy } from "../lib/copy";
  import type { QuickVimMode } from "../lib/quickVim";
  import Text from "./Text.svelte";

  const { mode }: { mode: QuickVimMode } = $props();
</script>

<div class="flex h-7 shrink-0 items-center gap-3 border-t px-3.5 text-[0.625rem] text-muted-foreground">
  {#if mode === "insert"}
    <span class="flex items-center gap-1">
      <Kbd>Ctrl+J</Kbd><Kbd>Ctrl+K</Kbd>
      <Text text={copy("agents.switcher.move")} />
    </span>
    <span class="flex items-center gap-1">
      <Kbd><CornerDownLeft /></Kbd>
      <Text text={copy("agents.switcher.open")} />
    </span>
    <span class="flex items-center gap-1">
      <Kbd>Esc</Kbd>
      <Text text={copy("agents.switcher.normal")} />
    </span>
  {:else}
    <span class="flex items-center gap-1">
      <Kbd>j</Kbd><Kbd>k</Kbd><Kbd>gg</Kbd><Kbd>G</Kbd>
      <Text text={copy("agents.switcher.move")} />
    </span>
    <span class="flex items-center gap-1">
      <Kbd>/</Kbd>
      <Text text={copy("agents.switcher.search")} />
    </span>
    <span class="flex items-center gap-1">
      <Kbd><CornerDownLeft /></Kbd><Kbd>l</Kbd>
      <Text text={copy("agents.switcher.open")} />
    </span>
    <span class="flex items-center gap-1">
      <Kbd>Esc</Kbd><Kbd>q</Kbd>
      <Text text={copy("agents.switcher.close")} />
    </span>
  {/if}
  <span class="ml-auto flex items-center gap-1">
    <Kbd>Ctrl+Tab</Kbd>
    <Text text={copy("agents.mru.title")} />
  </span>
</div>
