<script lang="ts">
  // A row's bullet, as an outliner's: every row has one, in the same column, so text lines up
  // whether or not it holds anything. A folded thread with something in it: the dot ringed. On a
  // thread, a click opens or folds it (as l and h do). The selected row's bullet is the mark that
  // it's selected (larger; the accent while the sidebar has the keyboard), as outliners do, rather
  // than a bar in the margin. The dot sits at the text's optical middle: set in the text's font, at
  // the middle of its small letters (vertical-align: middle), then raised toward its capitals' (a
  // line of names and dates is mostly capitals and figures; at the small letters' middle it looked
  // low).
  import { copyPlain } from "./copy";
  import { tally } from "./tally";

  const {
    folded,
    mark,
    ontoggle,
    plain = false,
  }: {
    folded: boolean;
    mark?: "focused" | "selected" | undefined;
    ontoggle?: () => void;
    /** The row's text starts with a name, in sans (namefont.ts): set in that font instead. */
    plain?: boolean;
  } = $props();
  const font = $derived(plain ? "font-plain" : "font-body");
  const dotTone = $derived(
    mark === "focused"
      ? `size-[7px] bg-primary ${folded ? "ring-[3px] ring-primary/30" : ""}`
      : mark === "selected"
        ? `size-[7px] bg-foreground/60 ${folded ? "ring-[3px] ring-muted-foreground/30" : ""}`
        : `size-[5px] bg-muted-foreground/70 ${folded ? "ring-[3px] ring-muted-foreground/25" : ""}`,
  );
</script>

{#snippet dot()}
  <span class="relative -top-[0.1em] inline-block rounded-full align-middle {dotTone}"></span>
{/snippet}

{#if ontoggle}
  <button
    class="block w-3 shrink-0 self-start text-center {font}"
    title={copyPlain("sidebar.bullet.toggle_title")}
    use:tally={"fold.toggle"}
    onclick={(e) => {
      e.stopPropagation();
      ontoggle();
    }}
  >
    {@render dot()}
  </button>
{:else}
  <span class="block w-3 shrink-0 self-start text-center {font}">{@render dot()}</span>
{/if}
