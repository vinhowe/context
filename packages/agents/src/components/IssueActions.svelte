<script lang="ts">
  import ArrowUpRight from "@lucide/svelte/icons/arrow-up-right";
  import Check from "@lucide/svelte/icons/check";
  import Clock from "@lucide/svelte/icons/clock";
  import Link2 from "@lucide/svelte/icons/link-2";
  import MessageSquare from "@lucide/svelte/icons/message-square";
  import Pencil from "@lucide/svelte/icons/pencil";
  import Play from "@lucide/svelte/icons/play";
  import RotateCcw from "@lucide/svelte/icons/rotate-ccw";

  import { Button } from "../lib/components/ui/button";
  import { Kbd } from "../lib/components/ui/kbd";
  import type { Issue } from "../lib/issues.svelte";

  const {
    issue,
    onSpawn,
    onApprove,
    onReject,
    onPark,
    onBlock,
    onEdit,
    onNote,
  }: {
    issue: Issue;
    onSpawn: (issue: Issue) => void;
    onApprove: (issue: Issue) => void;
    onReject: (issue: Issue) => void;
    onPark: (issue: Issue) => void;
    onBlock: (issue: Issue) => void;
    onEdit: (issue: Issue) => void;
    onNote: (issue: Issue) => void;
  } = $props();

  const ghostBtn = "px-1.5 text-muted-foreground hover:text-foreground";
</script>

<div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 border-y border-border/60 py-2">
  <div class="flex flex-wrap items-center gap-1.5">
    <Button variant="default" size="sm" tabindex={-1} onclick={() => onSpawn(issue)}>
      <Play />
      <span>Spawn</span>
      <Kbd>s</Kbd>
    </Button>
    {#if issue.status === "verify" || issue.status === "open" || issue.status === "in_progress"}
      <Button variant="outline" size="sm" tabindex={-1} onclick={() => onApprove(issue)}>
        <Check />
        <span>Close</span>
        <Kbd>a</Kbd>
      </Button>
    {/if}
    {#if issue.status === "verify" || issue.status === "closed"}
      <Button variant="outline" size="sm" tabindex={-1} onclick={() => onReject(issue)}>
        <RotateCcw />
        <span>Reject</span>
        <Kbd>r</Kbd>
      </Button>
    {/if}
  </div>
  <div class="flex flex-wrap items-center gap-0.5">
    <Button variant="ghost" size="sm" class={ghostBtn} tabindex={-1} onclick={() => onPark(issue)}>
      {#if issue.status === "later"}
        <ArrowUpRight />
        <span>Promote</span>
      {:else}
        <Clock />
        <span>Later</span>
      {/if}
      <Kbd>p</Kbd>
    </Button>
    <Button variant="ghost" size="sm" class={ghostBtn} tabindex={-1} onclick={() => onBlock(issue)}>
      <Link2 />
      <span>Blockers</span>
      <Kbd>b</Kbd>
    </Button>
    <Button variant="ghost" size="sm" class={ghostBtn} tabindex={-1} onclick={() => onEdit(issue)}>
      <Pencil />
      <span>Edit</span>
      <Kbd>e</Kbd>
    </Button>
    <Button variant="ghost" size="sm" class={ghostBtn} tabindex={-1} onclick={() => onNote(issue)}>
      <MessageSquare />
      <span>Note</span>
      <Kbd>c</Kbd>
    </Button>
  </div>
</div>
