<script lang="ts">
  // One card in the spread (CohereSpread.svelte): rendered in full in its canvas (live.ts) once it's
  // `lit`, flat until then (its foil's colour, its face, its words). Laid out LAYOUT wide at the
  // window's top left, put where it goes by `transform`. In the hand (not cohered), a little out of
  // the lamp's light; selected, ringed. `ask`: when it'll be asked about, under it (with a bell).
  import Bell from "@lucide/svelte/icons/bell";
  import { css } from "./colour";
  import type { Card } from "./cards";
  import { ASPECT, LAYOUT } from "./deck";
  import { MARGIN } from "./surface";

  const {
    card,
    transform,
    inHand,
    selected,
    z = 1,
    lit,
    ask,
    oncanvas,
    onclick,
    onpointermove,
    onpointerleave,
  }: {
    card: Card;
    transform: string;
    inHand: boolean;
    selected: boolean;
    z?: number;
    lit: boolean;
    ask?: { label: string; asking: boolean } | undefined;
    /** Its canvas, for live.ts to render into. */
    oncanvas: (el: HTMLCanvasElement) => void;
    onclick: () => void;
    onpointermove: (e: PointerEvent) => void;
    onpointerleave: () => void;
  } = $props();

  let canvas: HTMLCanvasElement | undefined = $state();
  $effect(() => {
    if (canvas) oncanvas(canvas);
  });
</script>

<button
  class="card"
  class:inHand
  class:selected
  aria-pressed={!inHand}
  style:width="{LAYOUT}px"
  style:height="{LAYOUT * ASPECT}px"
  style:transform
  style:z-index={z}
  style:--foil={card.foil}
  style:--face={css(card.face.body)}
  style:--ink={css(card.face.ink)}
  style="corner-shape: squircle"
  onclick={(e) => {
    e.stopPropagation();
    onclick();
  }}
  {onpointermove}
  {onpointerleave}
>
  <span class="face" class:hidden={lit} style="corner-shape: squircle">{card.words}</span>
  <canvas
    bind:this={canvas}
    class:hidden={!lit}
    style:left="{-MARGIN}px"
    style:top="{-MARGIN}px"
    style:width="{LAYOUT + 2 * MARGIN}px"
    style:height="{LAYOUT * ASPECT + 2 * MARGIN}px"
  ></canvas>
  {#if ask}
    <span class="ask" class:asking={ask.asking}><Bell size={18} />{ask.label}</span>
  {/if}
</button>

<style>
  .card {
    position: fixed;
    left: 0;
    top: 0;
    padding: 0;
    border: 0;
    border-radius: 28px;
    transform-origin: 50% 50%;
    background: var(--foil);
    box-shadow: 0 10px 30px rgb(0 0 0 / 0.45);
    cursor: pointer;
    transition:
      filter 200ms ease-out,
      transform 260ms ease-out;
  }
  .card.inHand {
    filter: brightness(0.62);
  }
  .card.inHand.selected,
  .card.inHand:hover {
    filter: brightness(0.85);
  }
  .card.selected {
    outline: 2px solid rgb(255 255 255 / 0.8);
    outline-offset: 6px;
  }
  .card:has(canvas:not(.hidden)) {
    background: transparent;
    box-shadow: none;
  }
  .ask {
    position: absolute;
    left: 0;
    right: 0;
    top: calc(100% + 26px);
    display: flex;
    justify-content: center;
    align-items: center;
    gap: 7px;
    color: rgb(154 156 179);
    font:
      500 19px/1 system-ui,
      sans-serif;
  }
  .ask.asking {
    color: rgb(240 200 120);
  }
  canvas {
    position: absolute;
    pointer-events: none;
  }
  .hidden {
    visibility: hidden;
  }
  .face {
    position: absolute;
    inset: 17px;
    padding: 12%;
    border-radius: 18px;
    background: var(--face);
    color: var(--ink);
    text-align: left;
    font:
      400 20px/1.32 "Crimson Pro",
      Georgia,
      serif;
    overflow: hidden;
  }
</style>
