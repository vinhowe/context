<script lang="ts">
  import { Icon } from "@context/ui";
  // What sits between a view's lines (rootlayout.ts RootMark): how many of a section's entries wait
  // for later days.
  import { Copy } from "@context/dev-review";
  import type { RootMark } from "./rootlayout";

  const { mark: m }: { mark: RootMark } = $props();
</script>

<div class="flex items-center gap-1.5 px-1.5 py-px text-[0.625rem] text-muted-foreground/70">
  <Icon name="calendar-clock" class="size-3 shrink-0" /><Copy
    id="sidebar.root_mark.waiting"
    params={{ count: m.waiting }}
  />
</div>
