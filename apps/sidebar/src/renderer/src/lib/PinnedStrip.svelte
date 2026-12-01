<script lang="ts">
  // The pinned strip, a band of its own under the header (and the thread's notes): the thread's
  // pins (at Today, the overall ones), due ones first, so they stay in view however far the log
  // scrolls. Each is a raised card (no border; its stance the pin's color, not a tint: it isn't a
  // row),
  // showing its entry formatted as the log does, up to four lines of it; a click
  // jumps to it in the log (so does gp, then the next); with more than three, the rest are a click
  // (or g') away. With several panes, the overall pins aren't said again in each pane not made yet.
  import { Copy } from "@context/dev-review";
  import { stanceOf } from "$shared/model";
  import { copyPlain } from "./copy";
  import { renderMarkdown } from "./md";
  import { withRefs } from "./refchips";
  import { followRef } from "./rowclick";
  import { jumpToPin } from "./pinkeys";
  import { termOf } from "./pinview";
  import { pinBorder, STANCE_ICON } from "./stance";
  import { store } from "./store.svelte";
  import { tally } from "./tally";
  import { track } from "./track";
  import { togglePins } from "./view.svelte";
  import { panes, thisPane } from "./panes.svelte";
  import Keys from "./Keys.svelte";
  import Pin from "@lucide/svelte/icons/pin";

  const { view } = thisPane();

  const SHOWN = 3;

  const strip = $derived(panes.list.length > 1 && !view.current ? [] : view.strip);
  const lines = $derived.by(() => {
    track(store.rev);
    const m = store.model;
    return strip.slice(0, SHOWN).map((p) => {
      const e = m.get(p.entry);
      const stance = e && stanceOf(e);
      return { id: p.entry, html: renderMarkdown(withRefs(m, e?.text ?? "")), term: termOf(m, p, view.today), stance };
    });
  });
  const more = $derived(strip.length - SHOWN);
</script>

{#if lines.length}
  <section class="flex shrink-0 flex-col gap-1 border-t border-border px-1.5 pt-1 pb-1.5 text-[13px]">
    <div class="flex items-center gap-1 px-0.5 text-[0.625rem] font-medium text-foreground/70">
      <Copy id="sidebar.pinned_strip.heading" /><span class="flex-1"></span><Keys keys="gp" class="h-3.5 font-normal" />
    </div>
    {#each lines as l (l.id)}
      <button
        type="button"
        class="flex min-w-0 items-start gap-1.5 rounded-md bg-card px-1.5 py-1 text-left shadow-sm hover:bg-accent/60 dark:bg-white/[0.07] dark:hover:bg-white/10 {pinBorder(
          l.stance,
        )}"
        title={copyPlain("sidebar.pinned_strip.item_title")}
        use:tally={"pin.jump"}
        onclick={(e) => followRef(e) || jumpToPin(l.id)}
      >
        <Pin
          class="mt-[0.2rem] size-3 shrink-0 {l.term.warn
            ? 'text-amber-600 dark:text-amber-400'
            : l.stance
              ? STANCE_ICON[l.stance]
              : 'text-muted-foreground'}"
        />
        <!-- Up to four lines of it, formatted as in the log. -->
        <div class="prose-entry line-clamp-4 min-w-0 flex-1 text-foreground/90">
          <!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitized by DOMPurify in md.ts -->
          {@html l.html}
        </div>
        <span
          class="mt-px shrink-0 text-[0.625rem] tabular-nums {l.term.warn
            ? 'text-amber-600 dark:text-amber-400'
            : 'text-muted-foreground/70'}"
        >
          {l.term.text}
        </span>
      </button>
    {/each}
    {#if more > 0}
      <button
        type="button"
        class="self-start rounded-sm px-1 text-[0.625rem] text-muted-foreground hover:bg-muted hover:text-foreground"
        title={copyPlain("sidebar.pinned_strip.more_title")}
        use:tally={"pins.view"}
        onclick={togglePins}
      >
        <Copy id="sidebar.pinned_strip.more" params={{ count: more }} />
      </button>
    {/if}
  </section>
{/if}
