<script lang="ts">
  import { Button, Icon, Kbd } from "@context/ui";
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
      <Icon name="play" />
      <span>Spawn</span>
      <Kbd>s</Kbd>
    </Button>
    {#if issue.status === "verify" || issue.status === "open" || issue.status === "in_progress"}
      <Button variant="outline" size="sm" tabindex={-1} onclick={() => onApprove(issue)}>
        <Icon name="check" />
        <span>Close</span>
        <Kbd>a</Kbd>
      </Button>
    {/if}
    {#if issue.status === "verify" || issue.status === "closed"}
      <Button variant="outline" size="sm" tabindex={-1} onclick={() => onReject(issue)}>
        <Icon name="rotate-ccw" />
        <span>Reject</span>
        <Kbd>r</Kbd>
      </Button>
    {/if}
  </div>
  <div class="flex flex-wrap items-center gap-0.5">
    <Button variant="ghost" size="sm" class={ghostBtn} tabindex={-1} onclick={() => onPark(issue)}>
      {#if issue.status === "later"}
        <Icon name="arrow-up-right" />
        <span>Promote</span>
      {:else}
        <Icon name="clock" />
        <span>Later</span>
      {/if}
      <Kbd>p</Kbd>
    </Button>
    <Button variant="ghost" size="sm" class={ghostBtn} tabindex={-1} onclick={() => onBlock(issue)}>
      <Icon name="link" />
      <span>Blockers</span>
      <Kbd>b</Kbd>
    </Button>
    <Button variant="ghost" size="sm" class={ghostBtn} tabindex={-1} onclick={() => onEdit(issue)}>
      <Icon name="pencil" />
      <span>Edit</span>
      <Kbd>e</Kbd>
    </Button>
    <Button variant="ghost" size="sm" class={ghostBtn} tabindex={-1} onclick={() => onNote(issue)}>
      <Icon name="message-square" />
      <span>Note</span>
      <Kbd>c</Kbd>
    </Button>
  </div>
</div>
