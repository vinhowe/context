<script lang="ts">
  // The day's coherences at the top of the sidebar, fixed above everything that scrolls, at a fixed
  // height. Cohered today: whole notes, as many as fit, each in its card's colour (pack.ts: one too
  // long for the band is set smaller, on its own), the next few every few seconds (held while the
  // pointer's on them). None yet: "pick coherences", over an arc of the day's deck as
  // blank cards. A click opens the table (main/cohere.ts), as :deal does; at a card whose reminder
  // has come (a bell before it: report.ts in shared), to say how it went; one still to come has its
  // time after it, quietly. Nothing with neither.
  import Bell from "@lucide/svelte/icons/bell";
  import "@fontsource/crimson-pro/400.css";
  import { coheredOn, plainWords } from "$shared/cohere";
  import { dealOn } from "$shared/deal";
  import { dayOf } from "$shared/plan";
  import { store } from "../store.svelte";
  import { clock } from "../time";
  import { track } from "../track";
  import { cardOf } from "./cards";
  import { css, inGamut } from "./colour";
  import { SIZES, turnsOf } from "./pack";
  import { hueOf } from "./random";

  /** The notes' room (px, inside the band's padding; the .notes height below says it too), the
   *  gap between them, how long before the next few (ms), and the most of the deck in the arc. */
  const ROOM = 150;
  const GAP = 5;
  const TURN_MS = 7000;
  const ARC = 7;

  let now = $state(Date.now());
  const day = $derived(dayOf(now));
  let page = $state(0);
  let held = $state(false);
  /** Each note's height at each of the sizes, measured as laid out (the hidden copy below). */
  let heights = $state<number[][]>([]);
  let measurer: HTMLElement | undefined = $state();
  let width = $state(0);
  /** The typeface is in (until then, the notes would be measured in another). */
  let typeIn = $state(false);
  void document.fonts.load('400 14px "Crimson Pro"').then(() => (typeIn = true));

  /** A card's colour for its words: its hue, light enough to read on the sidebar's dark, dark
   *  enough on its light. */
  const tints = (id: string) => {
    const h = (hueOf(id) * Math.PI) / 180;
    return { light: css(inGamut(0.5, 0.15, h)), dark: css(inGamut(0.8, 0.12, h)) };
  };

  /** Whether its reminder has come, and if not, when it will. */
  const askOf = (id: string) => {
    const at = store.model.reports.reminder(id)?.at;
    const asking = at !== undefined && Date.parse(at) <= now;
    return { asking, when: at && !asking ? clock(at) : undefined };
  };

  const lines = $derived.by(() => {
    track(store.rev);
    return coheredOn(store.model, day).map((id) => ({
      id,
      words: plainWords(store.model.get(id)?.text ?? "").replace(/\s+/g, " "),
      ...askOf(id),
      ...tints(id),
    }));
  });
  const deck = $derived.by(() => {
    track(store.rev);
    return lines.length
      ? []
      : dealOn(store.model, day)
          .slice(0, ARC)
          .map((id) => cardOf(store.model, id));
  });

  const turns = $derived(turnsOf(heights, ROOM, GAP));
  const shown = $derived(
    (turns[page % Math.max(1, turns.length)] ?? []).flatMap(({ note, size }) => {
      const l = lines[note];
      return l ? [{ ...l, size }] : [];
    }),
  );

  // The notes measured at each size, at the band's width, whenever they or the width change.
  $effect(() => {
    track(lines, width, typeIn);
    const m = measurer;
    if (!m) return;
    heights = [...m.children].map((note) => [...note.children].map((at) => (at as HTMLElement).offsetHeight));
  });

  $effect(() => {
    const clock = setInterval(() => (now = Date.now()), 60_000);
    const turn = setInterval(() => {
      if (!held) page++;
    }, TURN_MS);
    return () => {
      clearInterval(clock);
      clearInterval(turn);
    };
  });

  const open = () => {
    window.sidebar.cohereOpen(lines.find((l) => l.asking)?.id ?? null);
  };
</script>

{#if lines.length}
  <button
    class="band notes"
    title="The day's coherences"
    bind:clientWidth={width}
    onclick={open}
    onmouseenter={() => (held = true)}
    onmouseleave={() => (held = false)}
  >
    {#key page % Math.max(1, turns.length)}
      <span class="few" style:gap="{GAP}px">
        {#each shown as l (l.id)}
          <span class="note" style:font-size="{l.size}px" style:--light={l.light} style:--dark={l.dark}
            >{#if l.asking}<Bell class="bell" size={l.size - 2} />{/if}{l.words}{#if l.when}<span class="when"
                ><Bell size={l.size - 4} />{l.when}</span
              >{/if}</span
          >
        {/each}
      </span>
    {/key}
    <!-- Each note at each size, unseen, to measure. -->
    <span class="measure" aria-hidden="true" bind:this={measurer}>
      {#each lines as l (l.id)}
        <span>
          {#each SIZES as size (size)}
            <span class="note" style:font-size="{size}px"
              >{#if l.asking}<Bell class="bell" size={size - 2} />{/if}{l.words}{#if l.when}<span class="when"
                  ><Bell size={size - 4} />{l.when}</span
                >{/if}</span
            >
          {/each}
        </span>
      {/each}
    </span>
  </button>
{:else if deck.length}
  <button class="band pick" onclick={open}>
    <span class="label">pick coherences</span>
    <span class="arc">
      {#each deck as c, i (c.id)}
        {@const turn = (i - (deck.length - 1) / 2) * 9}
        <span
          class="card"
          style:transform="rotate({turn}deg)"
          style:background={c.foil}
          style:--face={css(c.face.body)}
          style="corner-shape: squircle"
        ></span>
      {/each}
    </span>
  </button>
{/if}

<style>
  .band {
    display: block;
    flex-shrink: 0;
    width: 100%;
    padding: 0;
    border: 0;
    border-bottom: 1px solid var(--color-sidebar-border);
    background: transparent;
    cursor: pointer;
    overflow: hidden;
    text-align: left;
  }
  .notes {
    position: relative;
    height: calc(150px + 14px);
    padding: 6px 10px 8px;
  }
  .few {
    display: flex;
    flex-direction: column;
    animation: in 260ms ease-out;
  }
  .note {
    display: block;
    font-family: "Crimson Pro", Georgia, serif;
    line-height: 1.32;
    color: var(--light);
  }
  .note :global(.bell) {
    display: inline;
    margin-right: 4px;
    vertical-align: -1px;
  }
  .when {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    margin-left: 6px;
    color: var(--color-muted-foreground);
    font:
      400 0.78em/1 system-ui,
      sans-serif;
    vertical-align: 1px;
    white-space: nowrap;
  }
  .measure {
    position: absolute;
    left: 10px;
    right: 10px;
    top: 0;
    visibility: hidden;
    pointer-events: none;
  }
  :global(.dark) .note {
    color: var(--dark);
  }
  @keyframes in {
    from {
      opacity: 0;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .few {
      animation: none;
    }
  }
  .pick {
    display: flex;
    flex-direction: column;
    align-items: center;
    height: 74px;
    padding-top: 8px;
  }
  .label {
    color: var(--color-muted-foreground);
    font-size: 12px;
  }
  .arc {
    position: relative;
    width: 100%;
    height: 48px;
    margin-top: 6px;
  }
  .card {
    position: absolute;
    left: calc(50% - 11px);
    top: 4px;
    width: 22px;
    height: 31px;
    border-radius: 4px;
    transform-origin: 50% 160px;
    box-shadow: 0 2px 6px rgb(0 0 0 / 0.35);
  }
  .card::after {
    content: "";
    position: absolute;
    inset: 2px;
    border-radius: 2px;
    background: var(--face);
  }
  .pick:hover .card {
    filter: brightness(1.15);
  }
</style>
