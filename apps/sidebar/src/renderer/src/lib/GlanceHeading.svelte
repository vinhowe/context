<script lang="ts">
  // A glance section's heading (glance.ts), drawn as an outline row: a view's fixed part, not an
  // entry, so it can't be edited or moved, but it's a row like any other: its bullet (ringed when
  // folded with something in it), its thread's name, and its entries under it, a level in. za, h
  // and l on it (or a click) fold it or open it again; ↵ goes into its thread.
  import { Tooltip } from "@context/ui";
  import { copyPlain } from "./copy";
  import type { Said } from "./glance";
  import type { Section } from "./outline";
  import { toggleSection } from "./outline-commands";
  import { tally } from "./tally";
  import { bulletMark } from "./rowmark";
  import Bullet from "./Bullet.svelte";
  import LineMark from "./LineMark.svelte";

  const {
    heading,
    folded,
    said,
    selected,
    focused,
    onselect,
  }: {
    heading: Section;
    folded: boolean;
    said: Said;
    selected: boolean;
    focused: boolean;
    onselect: () => void;
  } = $props();
</script>

<LineMark {selected} {focused} entry="heading">
  <Tooltip
    label={copyPlain("sidebar.glance_heading.title", undefined, folded ? "folded" : "open")}
    side="top"
    class="flex w-full"
  >
    <button
      type="button"
      class="flex w-full items-start gap-1 py-0.5 text-left font-medium text-foreground"
      use:tally={"fold.section"}
      onclick={() => {
        onselect();
        toggleSection(heading);
      }}
    >
      <Bullet plain folded={folded && said.count > 0} mark={bulletMark(selected, focused)} />
      <span class="min-w-0 flex-1 font-sans break-words">{said.name}</span>
    </button>
  </Tooltip>
</LineMark>
