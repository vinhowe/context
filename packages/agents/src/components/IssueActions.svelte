<script lang="ts">
  import { Button, Icon, Kbd } from "@context/ui";
  import { copy } from "../lib/copy";
  import type { Issue } from "../lib/issues.svelte";
  import Text from "./Text.svelte";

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
      <Text text={copy("agents.issues.action_spawn")} />
      <Kbd>s</Kbd>
    </Button>
    {#if issue.status === "verify" || issue.status === "open" || issue.status === "in_progress"}
      <Button variant="outline" size="sm" tabindex={-1} onclick={() => onApprove(issue)}>
        <Icon name="check" />
        <Text text={copy("agents.issues.action_close")} />
        <Kbd>a</Kbd>
      </Button>
    {/if}
    {#if issue.status === "verify" || issue.status === "closed"}
      <Button variant="outline" size="sm" tabindex={-1} onclick={() => onReject(issue)}>
        <Icon name="rotate-ccw" />
        <Text text={copy("agents.issues.action_reject")} />
        <Kbd>r</Kbd>
      </Button>
    {/if}
  </div>
  <div class="flex flex-wrap items-center gap-0.5">
    <Button variant="ghost" size="sm" class={ghostBtn} tabindex={-1} onclick={() => onPark(issue)}>
      {#if issue.status === "later"}
        <Icon name="arrow-up-right" />
        <Text text={copy("agents.issues.action_promote")} />
      {:else}
        <Icon name="clock" />
        <Text text={copy("agents.issues.action_later")} />
      {/if}
      <Kbd>p</Kbd>
    </Button>
    <Button variant="ghost" size="sm" class={ghostBtn} tabindex={-1} onclick={() => onBlock(issue)}>
      <Icon name="link" />
      <Text text={copy("agents.issues.action_blockers")} />
      <Kbd>b</Kbd>
    </Button>
    <Button variant="ghost" size="sm" class={ghostBtn} tabindex={-1} onclick={() => onEdit(issue)}>
      <Icon name="pencil" />
      <Text text={copy("agents.issues.action_edit")} />
      <Kbd>e</Kbd>
    </Button>
    <Button variant="ghost" size="sm" class={ghostBtn} tabindex={-1} onclick={() => onNote(issue)}>
      <Icon name="message-square" />
      <Text text={copy("agents.issues.action_note")} />
      <Kbd>c</Kbd>
    </Button>
  </div>
</div>
