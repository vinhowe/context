<script lang="ts">
  // A key or chord as a Kbd chip, with @context/ui 2.5D icons for modifier and special-key glyphs:
  // "⌥⇥", "⌘↵", "⌃6", "⇧Esc", "Space", "gg". Everything that isn't a glyph stays text.
  import { Icon, type IconName, Kbd, cn } from "@context/ui";

  const { keys, class: className = "" }: { keys: string; class?: string } = $props();

  const KEY_ICONS: Readonly<Record<string, IconName>> = {
    "⌘": "command",
    "⌥": "option",
    "⇧": "shift",
    "⌃": "chevron-up",
    "↵": "corner-down-left",
    "⇥": "arrow-right-to-line",
    "⌫": "backspace",
    "↑": "arrow-up",
    "↓": "arrow-down",
    "←": "arrow-left",
    "→": "arrow-right",
  };

  type Part = { icon: IconName } | { text: string };
  const parts = $derived.by((): Part[] => {
    const out: Part[] = [];
    for (const ch of keys) {
      const icon = KEY_ICONS[ch];
      const last = out.at(-1);
      if (icon) out.push({ icon });
      else if (last && "text" in last) last.text += ch;
      else out.push({ text: ch });
    }
    return out;
  });
</script>

<Kbd variant="muted" class={cn("h-4 gap-px px-1 font-sans", className)}>
  {#each parts as part, i (i)}
    {#if "icon" in part}
      <Icon name={part.icon} class="size-2.5" strokeWidth={2.25} />
    {:else}
      <span>{part.text}</span>
    {/if}
  {/each}
</Kbd>
