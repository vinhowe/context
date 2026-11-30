<script lang="ts">
  import { CANVAS_Z } from "#lib/canvas-layers";
  import { fontClassForVoice } from "#lib/live-preview-theme";
  import type { RenderedCard, RunKind, TextFont } from "#lib/wasm/bridge";

  interface Props {
    cards: RenderedCard[];
  }

  const { cards }: Props = $props();

  function fontClass(kind: RunKind, voice: TextFont): string {
    if (kind === "heading") {
      const cls = voice === "serif" ? "font-sans" : fontClassForVoice(voice);
      return `${cls} tracking-tight text-foreground`;
    }
    if (kind === "code") return "font-mono text-foreground";
    if (kind === "math_fallback") return "font-mono text-destructive";
    if (kind === "math") return "font-prose text-foreground";
    return `${fontClassForVoice(voice)} text-foreground`;
  }
</script>

<div class="pointer-events-none fixed inset-0 overflow-hidden" style:z-index={CANVAS_Z.cards} aria-hidden="true">
  {#each cards as card (card.node_id)}
    {#if !card.is_editing}
      {@const z = card.zoom}
      {@const isLoose = card.style.chrome === "loose"}
      <div
        data-card-id={card.node_id}
        data-card-chrome={card.style.chrome}
        data-card-font={card.style.font}
        class="absolute top-0 left-0 origin-center"
        style:width="{Math.max(card.screen_width, card.layout.size_width * z)}px"
        style:height="{Math.max(card.screen_height, card.layout.size_height * z)}px"
        style:border-radius="{isLoose ? 0 : 12 * z}px"
        style:transform="translate3d({card.screen_x}px, {card.screen_y}px, 0) rotate({card.rotation_rad}rad)"
      >
        {#each card.layout.pills as pill, i (i)}
          <div
            class="absolute {pill.is_error ? 'border border-destructive/40 bg-destructive/10' : 'bg-muted/90'}"
            style:left="{pill.rect.x * z}px"
            style:top="{pill.rect.y * z}px"
            style:width="{pill.rect.width * z}px"
            style:height="{pill.rect.height * z}px"
            style:border-radius="{4 * z}px"
          ></div>
        {/each}

        {#each card.layout.rules as rule, i (i)}
          <div
            class="absolute bg-foreground/80"
            style:left="{rule.x * z}px"
            style:top="{rule.y * z}px"
            style:width="{rule.width * z}px"
            style:height="{Math.max(1, rule.thickness * z)}px"
          ></div>
        {/each}

        {#each card.layout.runs as run, i (i)}
          <span
            data-card-run={run.kind}
            class="absolute whitespace-pre leading-none {fontClass(run.kind, card.style.font)}"
            class:font-semibold={run.bold}
            class:italic={run.italic}
            style:left="{run.x * z}px"
            style:top="{run.y * z}px"
            style:font-size="{run.font_size * z}px"
          >
            {run.text}
          </span>
        {/each}
      </div>
    {/if}
  {/each}
</div>
