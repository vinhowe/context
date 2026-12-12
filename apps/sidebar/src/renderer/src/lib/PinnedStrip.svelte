<script lang="ts">
  import { Icon, Tooltip } from "@context/ui";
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
  import { jumpToPin } from "./entry-commands";
  import { termOf } from "./pinview";
  import { pinBorder, STANCE_ICON } from "./stance";
  import { store } from "./store.svelte";
  import { tally } from "./tally";
  import { track } from "./track";
  import { togglePins } from "./view.svelte";
  import { panes, thisPane } from "./panes.svelte";
  import Keys from "./Keys.svelte";

  const { view } = thisPane();

  const SHOWN = 3;

  const strip = $derived(panes.list.length > 1 && !view.current ? [] : view.strip);
  const lines = $derived.by(() => {
    track(store.rev);
    const m = store.model;
    return strip.slice(0, SHOWN).map((p) => {
      const e = m.get(p.entry);
      const stance = e && stanceOf(e);
      return {
        id: p.entry,
        html: renderMarkdown(withRefs(m, e?.text ?? "", view.current?.id, view.hidden)),
        term: termOf(m, p, view.today),
        stance,
      };
    });
  });
  const more = $derived(strip.length - SHOWN);
</script>

{#if lines.length}
  <section class="flex shrink-0 flex-col gap-1 border-t border-border/50 px-2 pt-1.5 pb-1.5 text-body">
    <div class="flex items-center gap-1 px-0.5 text-2xs font-medium text-foreground/70">
      <Copy id="sidebar.pinned_strip.heading" /><span class="flex-1"></span><Keys keys="gp" class="h-3.5 font-normal" />
    </div>
    {#each lines as l (l.id)}
      <Tooltip label={copyPlain("sidebar.pinned_strip.item_title")} side="bottom" class="flex min-w-0 w-full">
        <button
          type="button"
          class="flex min-w-0 flex-1 items-start gap-1.5 rounded-control border border-pod-border bg-surface/80 px-2 py-1 text-left transition-colors hover:bg-accent/60 {pinBorder(
            l.stance,
          )}"
          aria-label={copyPlain("sidebar.pinned_strip.item_title")}
          use:tally={"pin.jump"}
          onclick={(e) => followRef(e) || jumpToPin(l.id)}
        >
          <Icon
            name="pin"
            class="mt-0.5 size-3 shrink-0 {l.term.warn
              ? 'text-warning'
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
            class="mt-px shrink-0 text-3xs tabular-nums {l.term.warn ? 'text-warning' : 'text-muted-foreground/70'}"
          >
            {l.term.text}
          </span>
        </button>
      </Tooltip>
    {/each}
    {#if more > 0}
      <Tooltip label={copyPlain("sidebar.pinned_strip.more_title")} side="bottom" align="start" class="self-start">
        <button
          type="button"
          class="rounded-sm px-1 text-2xs text-muted-foreground hover:bg-muted hover:text-foreground"
          aria-label={copyPlain("sidebar.pinned_strip.more_title")}
          use:tally={"pins.view"}
          onclick={togglePins}
        >
          <Copy id="sidebar.pinned_strip.more" params={{ count: more }} />
        </button>
      </Tooltip>
    {/if}
  </section>
{/if}
