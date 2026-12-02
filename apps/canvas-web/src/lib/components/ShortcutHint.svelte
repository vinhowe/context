<script lang="ts">
  import { Kbd, cn } from "@context/ui";
  import { ArrowBigUp, Command, Option } from "@lucide/svelte";
  import { parseShortcutKeys } from "#lib/shortcut-keys";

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
      <Kbd variant="keycap" class="px-1">
        <Command aria-hidden="true" />
        <span class="sr-only">Command</span>
      </Kbd>
    {:else if key === "⇧"}
      <Kbd variant="keycap" class="px-1">
        <ArrowBigUp aria-hidden="true" />
        <span class="sr-only">Shift</span>
      </Kbd>
    {:else if key === "⌥"}
      <Kbd variant="keycap" class="px-1">
        <Option aria-hidden="true" />
        <span class="sr-only">Option</span>
      </Kbd>
    {:else}
      <Kbd variant="keycap" class={key.length === 1 ? "px-1" : undefined}><span>{key}</span></Kbd>
    {/if}
  {/each}
</span>
