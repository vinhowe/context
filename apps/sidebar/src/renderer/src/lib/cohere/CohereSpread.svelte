<script lang="ts">
  // The table (main/cohere.ts): the day's cards on a dark table under a lamp. Those cohered today
  // stand in a row in its light; the rest of the day's deck is fanned along the bottom like a hand
  // held, a little out of the light. A click on a card in the hand, or ↵ or space on the one
  // selected, coheres it today and it goes up into the row; one in the row goes back into the hand,
  // cohered no longer. h and l (or ← →) move along the row or the hand, k and j (↑ ↓) between them.
  // Every card is rendered in full while it's up (live.ts), the one the pointer's on turning toward
  // it. Under the card selected (or pointed at), how it's gone and when it'll be asked about
  // (CardNotes.svelte): r writes today's report, t picks when to be asked. Opened from a reminder,
  // it's at that card, writing. Esc, q, or a click on the table puts it away.
  import "@fontsource/crimson-pro/400.css";
  import { onMount } from "svelte";
  import { coheredOn } from "$shared/cohere";
  import { dealOn } from "$shared/deal";
  import type { Id } from "$shared/model";
  import { dayOf } from "$shared/plan";
  import { cohereDrafts } from "$shared/report";
  import { store } from "../store.svelte";
  import { stamp } from "../time";
  import { track } from "../track";
  import CardView from "./Card.svelte";
  import CardNotes from "./CardNotes.svelte";
  import { cardOf } from "./cards";
  import { ASPECT, LAYOUT, hand, standing, transformOf, type Pose } from "./deck";
  import { cardGpu } from "./gpu";
  import type { Mode } from "./later";
  import { Live } from "./live";

  type Row = "row" | "hand";

  let day = $state(dayOf(Date.now()));
  let w = $state(window.innerWidth);
  let h = $state(window.innerHeight);
  let up = $state(false);
  let sel = $state<{ row: Row; i: number }>({ row: "hand", i: 0 });
  let pointed = $state<Id | null>(null);
  /** Writing a report, or picking when to be asked, and for which card. */
  let mode = $state<Mode>("none");
  let target = $state<Id | null>(null);
  /** The cards are rendered in full (there's a GPU, and they're ready). */
  let lit = $state(false);
  const canvases: Record<Id, HTMLCanvasElement | undefined> = {};
  const live = new Live();

  const cohered = $derived.by(() => {
    track(store.rev);
    return coheredOn(store.model, day).map((id) => cardOf(store.model, id));
  });
  const held = $derived.by(() => {
    track(store.rev);
    return dealOn(store.model, day).map((id) => cardOf(store.model, id));
  });
  const all = $derived([...cohered, ...held]);
  const selectedId = $derived(pointed === null ? (sel.row === "row" ? cohered : held)[sel.i]?.id : undefined);
  /** The hand's card raised: the one pointed at, else the one selected. */
  const raised = $derived(held.findIndex((c) => c.id === (pointed ?? selectedId)));
  const rowPoses = $derived(standing(cohered.length, { w, h }));
  const handPoses = $derived(hand(held.length, raised, { w, h }));
  /** The card whose notes show: the one written about, else the one pointed at or selected. */
  const noted = $derived(mode === "none" ? (pointed ?? selectedId) : target);
  const notesAt = $derived(noted ? notesPlace(noted) : undefined);

  // Each card ready to render while it's up (cards come and go as they're cohered).
  $effect(() => {
    const shown = all;
    if (up) void live.hold(shown, (id) => canvases[id]).then((ok) => (lit = ok));
  });

  function placeOf(id: Id): { pose: Pose | undefined; inHand: boolean; z: number } {
    const r = cohered.findIndex((c) => c.id === id);
    if (r >= 0) return { pose: rowPoses[r], inHand: false, z: 50 };
    const i = held.findIndex((c) => c.id === id);
    return { pose: handPoses[i], inHand: true, z: i === raised ? 40 : 10 + i };
  }

  /** When a card in the row will be asked about (or that it's asking now). */
  function askOf(id: Id): { label: string; asking: boolean } | undefined {
    track(store.rev);
    const at = store.model.reports.reminder(id)?.at;
    if (!at) return undefined;
    const asking = Date.parse(at) <= Date.now();
    return { label: asking ? "asking" : stamp(at), asking };
  }

  /** Where a card's notes go: below it in the row, above it in the hand. */
  function notesPlace(id: Id): { x: number; y: number; above: boolean } | undefined {
    const { pose, inHand } = placeOf(id);
    if (!pose) return undefined;
    const half = ((LAYOUT * ASPECT) / 2) * pose.scale + 12;
    return { x: Math.max(160, Math.min(w - 160, pose.x)), y: inHand ? pose.y - half : pose.y + half, above: inHand };
  }

  /** Start writing about the card selected (or pointed at), or picking when to be asked. */
  function start(m: Mode): void {
    const id = pointed ?? selectedId;
    if (!id) return;
    target = id;
    mode = m;
  }

  /** In the hand, cohered today (up into the row); in the row, cohered no longer. */
  function toggle(id: Id): void {
    void store.append(cohereDrafts(store.model, { entry: id, day, on: !cohered.some((c) => c.id === id) }));
  }

  function close(): void {
    if (!up) return;
    up = false;
    mode = "none";
    live.run(false);
    window.sidebar.cohereClose();
  }

  function point(id: Id, e: PointerEvent): void {
    pointed = id;
    const r = (e.currentTarget as Element).getBoundingClientRect();
    live.aim(id, { fx: (e.clientX - r.left) / r.width - 0.5, fy: (e.clientY - r.top) / r.height - 0.5 });
  }

  /** The selection along its row (`by`), or to the other row (`to`). */
  function move(by: number, to?: Row): void {
    pointed = null;
    live.aim(null);
    const row = to ?? sel.row;
    const n = (row === "row" ? cohered : held).length;
    if (!n) return;
    sel = { row, i: Math.max(0, Math.min(n - 1, to ? sel.i : sel.i + by)) };
  }

  /** The keys while it's up. */
  const KEYS: Record<string, () => void> = {
    Escape: close,
    q: close,
    h: () => move(-1),
    ArrowLeft: () => move(-1),
    l: () => move(1),
    ArrowRight: () => move(1),
    k: () => move(0, "row"),
    ArrowUp: () => move(0, "row"),
    j: () => move(0, "hand"),
    ArrowDown: () => move(0, "hand"),
    Enter: () => {
      if (selectedId) toggle(selectedId);
    },
    r: () => {
      start("report");
    },
    t: () => {
      start("later");
    },
  };
  KEYS[" "] = KEYS.Enter ?? close;

  function key(e: KeyboardEvent): void {
    const run = KEYS[e.key];
    if (!run || mode !== "none" || e.defaultPrevented) return;
    e.preventDefault();
    run();
  }

  /** Where the selection starts: at the card to report on, if there's one, else in the hand if
   *  there's anything in it. */
  function opened(report: Id | null): void {
    day = dayOf(Date.now());
    const r = report ? cohered.findIndex((c) => c.id === report) : -1;
    const i = report ? held.findIndex((c) => c.id === report) : -1;
    sel = r >= 0 ? { row: "row", i: r } : i >= 0 ? { row: "hand", i } : { row: held.length ? "hand" : "row", i: 0 };
    pointed = null;
    mode = report ? "report" : "none";
    target = report;
    up = true;
    live.run(true);
  }

  onMount(() => {
    void store.init();
    // The GPU's work made now, while the table's hidden, so it's ready when it's first wanted.
    void cardGpu();
    window.sidebar.onCohereOpen(opened);
    const resize = () => {
      w = window.innerWidth;
      h = window.innerHeight;
    };
    window.addEventListener("resize", resize);
    window.addEventListener("keydown", key);
    window.addEventListener("blur", close);
    return () => {
      live.run(false);
      window.removeEventListener("resize", resize);
      window.removeEventListener("keydown", key);
      window.removeEventListener("blur", close);
    };
  });
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="table" class:up onclick={close}>
  {#each all as c (c.id)}
    {@const at = placeOf(c.id)}
    {#if at.pose}
      <CardView
        card={c}
        transform={transformOf(at.pose)}
        inHand={at.inHand}
        selected={c.id === selectedId}
        z={at.z}
        {lit}
        ask={at.inHand ? undefined : askOf(c.id)}
        oncanvas={(el: HTMLCanvasElement) => {
          canvases[c.id] = el;
        }}
        onclick={() => {
          toggle(c.id);
        }}
        onpointermove={(e: PointerEvent) => {
          point(c.id, e);
        }}
        onpointerleave={() => {
          pointed = null;
          live.aim(null);
        }}
      />
    {/if}
  {/each}
  {#if noted && notesAt}
    <CardNotes
      entry={noted}
      {day}
      {mode}
      onmode={(m: Mode) => {
        mode = m;
      }}
      {...notesAt}
    />
  {/if}
  <p class="keys">
    <span>↵ cohere</span><span>r report</span><span>t remind</span><span>hjkl move</span><span>esc close</span>
  </p>
</div>

<style>
  /* Context's table under its lamp (holocss.ts), one look in light or dark: the foil is made for it. */
  .table {
    position: fixed;
    inset: 0;
    background: radial-gradient(ellipse 70% 55% at 50% 32%, #1d2030, #0d0e15 70%), #0d0e15;
    opacity: 0;
    transition: opacity 160ms ease-out;
  }
  .table.up {
    opacity: 1;
  }
  .keys {
    position: fixed;
    left: 0;
    right: 0;
    top: 18px;
    margin: 0;
    display: flex;
    justify-content: center;
    gap: 22px;
    color: rgb(154 156 179 / 0.8);
    font:
      500 12px/1 system-ui,
      sans-serif;
  }
</style>
