<script lang="ts">
  import { ArrowBigUp, Command, Option } from "@lucide/svelte";
  import Kbd from "#lib/components/ui/kbd/Kbd.svelte";
  import { cn } from "#lib/utils";

  interface Props {
    shortcut: string;
    class?: string;
  }

  const { shortcut, class: className }: Props = $props();

  const APPLE_MODS = new Set(["⌘", "⇧", "⌥"]);

  function parseShortcutKeys(raw: string): string[] {
    const keys: string[] = [];
    let rest = raw.trim();
    while (rest.length > 0 && APPLE_MODS.has(rest[0] ?? "")) {
      const mod = rest[0];
      if (mod) keys.push(mod);
      rest = rest.slice(1);
    }
    if (!rest) return keys;
    if (rest === "+") {
      keys.push("+");
      return keys;
    }
    for (const part of rest.split("+")) {
      keys.push(part || "+");
    }
    return keys.filter((k, i, arr) => !(k === "+" && i > 0 && arr[i - 1] === "+"));
  }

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
      <Kbd class={key.length === 1 ? "px-1" : undefined}>{key}</Kbd>
    {/if}
  {/each}
</span>
