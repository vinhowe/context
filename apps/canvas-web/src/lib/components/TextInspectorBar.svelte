<script lang="ts">
  import { Minus, Plus, Square, TextAlignCenter, TextAlignEnd, TextAlignStart, Type } from "@lucide/svelte";
  import Button from "#lib/components/ui/button/Button.svelte";
  import FloatingBar from "#lib/components/ui/floating-bar/FloatingBar.svelte";
  import Separator from "#lib/components/ui/separator/Separator.svelte";
  import { fontClassForVoice } from "#lib/live-preview-theme";
  import type { CardStyle, TextAlign, TextFont } from "#lib/wasm/bridge";

  interface Props {
    style: CardStyle;
    onSetFont: (font: TextFont) => void;
    onSetAlign: (align: TextAlign) => void;
    onAdjustSize: (deltaPx: number) => void;
    onToggleChrome: () => void;
  }

  const { style, onSetFont, onSetAlign, onAdjustSize, onToggleChrome }: Props = $props();

  const FONTS: { id: TextFont; label: string }[] = [
    { id: "serif", label: "Serif" },
    { id: "sans", label: "Sans" },
    { id: "rounded", label: "Allo" },
    { id: "sketch", label: "Comic" },
    { id: "mono", label: "Mono" },
  ];

  function preventFocusLoss(e: MouseEvent): void {
    e.preventDefault();
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  data-text-inspector
  class="pointer-events-none fixed inset-x-0 bottom-4 z-20 flex justify-center px-4"
  onmousedown={preventFocusLoss}
>
  <FloatingBar>
    {#each FONTS as f (f.id)}
      <Button
        data-font-choice={f.id}
        variant={style.font === f.id ? "default" : "ghost"}
        aria-pressed={style.font === f.id}
        class="px-2 text-xs {fontClassForVoice(f.id)}"
        onclick={() => onSetFont(f.id)}
      >
        {f.label}
      </Button>
    {/each}

    <Separator />

    <Button title="Smaller text" class="px-1.5" onclick={() => onAdjustSize(-2)}>
      <Minus class="size-3.5" />
    </Button>
    <span class="inline-flex h-7 min-w-8 items-center justify-center text-xs tabular-nums text-muted-foreground">
      {Math.round(style.base_font_size)}
    </span>
    <Button title="Larger text" class="px-1.5" onclick={() => onAdjustSize(2)}>
      <Plus class="size-3.5" />
    </Button>

    <Separator />

    <Button
      variant={style.align === "left" ? "default" : "ghost"}
      aria-pressed={style.align === "left"}
      title="Align left"
      class="px-1.5"
      onclick={() => onSetAlign("left")}
    >
      <TextAlignStart class="size-3.5" />
    </Button>
    <Button
      variant={style.align === "center" ? "default" : "ghost"}
      aria-pressed={style.align === "center"}
      title="Align center"
      class="px-1.5"
      onclick={() => onSetAlign("center")}
    >
      <TextAlignCenter class="size-3.5" />
    </Button>
    <Button
      variant={style.align === "right" ? "default" : "ghost"}
      aria-pressed={style.align === "right"}
      title="Align right"
      class="px-1.5"
      onclick={() => onSetAlign("right")}
    >
      <TextAlignEnd class="size-3.5" />
    </Button>

    <Separator />

    <Button
      data-toggle-chrome
      variant="ghost"
      title={style.chrome === "loose" ? "Wrap in Card" : "Convert to Loose Text"}
      class="gap-1.5 px-2 text-xs"
      onclick={onToggleChrome}
    >
      {#if style.chrome === "loose"}
        <Square class="size-3.5" />
        <span>Card</span>
      {:else}
        <Type class="size-3.5" />
        <span>Loose</span>
      {/if}
    </Button>
  </FloatingBar>
</div>
