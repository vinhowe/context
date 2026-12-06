<script lang="ts">
  // A row's bullet, as an outliner's: every row has one, in the same column, so text lines up
  // whether or not it holds anything. A folded thread with something in it: the dot ringed. On a
  // thread, a click opens or folds it (as l and h do). The selected row's bullet is the mark that
  // it's selected (larger; the accent while the sidebar has the keyboard), as outliners do, rather
  // than a bar in the margin. Alignment to the first line's cap-height box is handled structurally
  // one layer up by `GutterMark`.
  import { copyPlain } from "./copy";
  import GutterMark from "./GutterMark.svelte";

  const {
    folded,
    mark,
    ontoggle,
    plain = false,
    visual = false,
  }: {
    folded: boolean;
    mark?: "focused" | "selected" | undefined;
    ontoggle?: () => void;
    /** The row's text starts with a name, in sans (namefont.ts): set in that font instead. */
    plain?: boolean;
    /** Row is part of an active VISUAL range. */
    visual?: boolean;
  } = $props();
  const font = $derived(plain ? "font-sans" : "font-prose");
  const dotTone = $derived(
    mark === "focused"
      ? `size-[7px] surface-ceramic-swatch ${visual ? "bg-amber-500" : "bg-primary"} ${folded ? "ring-[3px] ring-primary/30" : ""}`
      : mark === "selected"
        ? `size-[7px] ${visual ? "bg-amber-500/80" : "bg-foreground/60"} ${folded ? "ring-[3px] ring-muted-foreground/30" : ""}`
        : `size-[5px] bg-muted-foreground/70 ${folded ? "ring-[3px] ring-muted-foreground/25" : ""}`,
  );
</script>

<GutterMark
  {font}
  tooltip={ontoggle ? copyPlain("sidebar.bullet.toggle_title") : undefined}
  tallyKey={ontoggle ? "fold.toggle" : undefined}
  onclick={ontoggle
    ? (e: MouseEvent) => {
        e.stopPropagation();
        ontoggle();
      }
    : undefined}
>
  <span class="block rounded-full {dotTone}"></span>
</GutterMark>
