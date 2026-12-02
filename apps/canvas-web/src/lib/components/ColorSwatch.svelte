<script lang="ts">
  import { type OklchColor, oklchToCss } from "#lib/color";
  import CanvasTooltip from "#lib/components/CanvasTooltip.svelte";

  interface Props {
    color: OklchColor;
    active: boolean;
    label: string;
    size?: "sm" | "md";
    onclick: () => void;
  }

  const { color, active, label, size = "md", onclick }: Props = $props();

  const dotClass = $derived(size === "sm" ? "size-4" : "size-4.5");
</script>

<CanvasTooltip {label} side="top">
  <button
    type="button"
    aria-label={label}
    aria-pressed={active}
    class="group inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-control transition-colors hover:bg-(--btn-ghost-hover)"
    {onclick}
  >
    <span
      class="surface-ceramic-swatch block rounded-full border border-foreground/20 transition-transform group-hover:scale-110 {dotClass} {active
        ? 'scale-105 ring-2 ring-foreground ring-offset-2 ring-offset-surface'
        : ''}"
      style:background-color={oklchToCss(color)}
    ></span>
  </button>
</CanvasTooltip>
