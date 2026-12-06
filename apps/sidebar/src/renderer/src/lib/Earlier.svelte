<script lang="ts">
  // Under an open fold that shows only its newest entries: how many earlier ones it leaves out, and
  // ↵ to go in and see them all.
  import { Tooltip } from "@context/ui";
  import { Copy } from "@context/dev-review";
  import { copyPlain } from "./copy";
  import type { Row } from "./outline";
  import { tally } from "./tally";
  import { switchTo } from "./view.svelte";
  import Keys from "./Keys.svelte";
  import { INDENT } from "./indent";

  const { row }: { row: Row } = $props();
</script>

<div class="flex pr-1.5 pb-0.5 pl-0.5 text-2xs text-muted-foreground/70">
  <Tooltip label={copyPlain("sidebar.earlier.title")} side="top">
    <button
      type="button"
      class="flex items-center gap-1 hover:text-foreground"
      style:padding-left="{(row.visualDepth + 1) * INDENT}px"
      use:tally={"fold.earlier"}
      onclick={() => switchTo(row.entry.id)}
    >
      <Copy id="sidebar.earlier.count" params={{ count: row.earlier ?? 0 }} /><Keys keys="↵" class="h-3.5" /><Copy
        id="sidebar.earlier.go_in"
      />
    </button>
  </Tooltip>
</div>
