<script lang="ts">
  // A key or chord as a Kbd chip, with Lucide icons for the modifier and special-key glyphs:
  // "⌥⇥", "⌘↵", "⌃6", "⇧Esc", "Space", "gg". Everything that isn't a glyph stays text.
  import type { Component } from "svelte";
  import Command from "@lucide/svelte/icons/command";
  import Option from "@lucide/svelte/icons/option";
  import Shift from "@lucide/svelte/icons/arrow-big-up";
  import Control from "@lucide/svelte/icons/chevron-up";
  import Return from "@lucide/svelte/icons/corner-down-left";
  import Tab from "@lucide/svelte/icons/arrow-right-to-line";
  import Up from "@lucide/svelte/icons/arrow-up";
  import Down from "@lucide/svelte/icons/arrow-down";
  import Left from "@lucide/svelte/icons/arrow-left";
  import Right from "@lucide/svelte/icons/arrow-right";
  import { Kbd } from "$lib/components/ui/kbd";
  import { cn } from "$lib/utils";

  const { keys, class: className = "" }: { keys: string; class?: string } = $props();

  const ICONS: Record<string, Component> = {
    "⌘": Command,
    "⌥": Option,
    "⇧": Shift,
    "⌃": Control,
    "↵": Return,
    "⇥": Tab,
    "↑": Up,
    "↓": Down,
    "←": Left,
    "→": Right,
  };

  type Part = { icon: Component } | { text: string };
  const parts = $derived.by((): Part[] => {
    const out: Part[] = [];
    for (const ch of keys) {
      const icon = ICONS[ch];
      const last = out.at(-1);
      if (icon) out.push({ icon });
      else if (last && "text" in last) last.text += ch;
      else out.push({ text: ch });
    }
    return out;
  });
</script>

<Kbd class={cn("h-4 gap-px px-1 font-plain", className)}>
  {#each parts as part, i (i)}
    {#if "icon" in part}
      <part.icon class="size-2.5" strokeWidth={2.25} />
    {:else}
      <span>{part.text}</span>
    {/if}
  {/each}
</Kbd>
