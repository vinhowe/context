<script lang="ts">
  import { ArrowBigUp, Command, Option } from "@lucide/svelte";
  import Kbd from "#lib/components/ui/kbd/Kbd.svelte";
  import { parseShortcutKeys } from "#lib/shortcut-keys";
  import { cn } from "#lib/utils";

  interface Props {
    shortcut: string;
    class?: string;
  }

  const { shortcut, class: className }: Props = $props();

  const keys = $derived(parseShortcutKeys(shortcut));
</script>

<span data-slot="kbd-group" class={cn("inline-flex shrink-0 items-center gap-1", className)}>
  {#each keys as key, i (`${key}-${i}`)}
    {#if key === "⌘"}
      <Kbd class="px-1">
        <Command aria-hidden="true" />
        <span class="sr-only">Command</span>
      </Kbd>
    {:else if key === "⇧"}
      <Kbd class="px-1">
        <ArrowBigUp aria-hidden="true" />
        <span class="sr-only">Shift</span>
      </Kbd>
    {:else if key === "⌥"}
      <Kbd class="px-1">
        <Option aria-hidden="true" />
        <span class="sr-only">Option</span>
      </Kbd>
    {:else}
      <Kbd class={key.length === 1 ? "px-1" : undefined}><span>{key}</span></Kbd>
    {/if}
  {/each}
</span>
