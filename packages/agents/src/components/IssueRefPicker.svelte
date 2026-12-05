<script lang="ts">
  import type { Issue, IssueStatus } from "@context/issues/core";
  import { Icon, type IconName } from "@context/ui";

  import type { EditorPopupController } from "../lib/editorPopup.svelte";
  import { formatIssueRefTooltip } from "../lib/issueRefs";
  import EditorPopupList from "./EditorPopupList.svelte";

  const { popup }: { popup: EditorPopupController<Issue> } = $props();

  const STATUS_ICON: Record<IssueStatus, { readonly name: IconName; readonly cls: string }> = {
    in_progress: { name: "circle-dashed", cls: "text-info" },
    verify: { name: "eye", cls: "text-warning" },
    closed: { name: "check-circle", cls: "text-success" },
    later: { name: "clock", cls: "text-muted-foreground" },
    dismissed: { name: "circle-x", cls: "text-muted-foreground" },
    open: { name: "circle-dot", cls: "text-foreground" },
  };
</script>

<EditorPopupList
  {popup}
  ariaLabel="Reference issue"
  pickerKind="issue-ref"
  keyOf={(issue: Issue) => issue.id}
  labelOf={(issue: Issue) => formatIssueRefTooltip(issue.id, issue)}
>
  {#snippet item(issue: Issue)}
    {@const icon = STATUS_ICON[issue.status]}
    <Icon name={icon.name} class={`size-3.5 shrink-0 ${icon.cls}`} />
    <span class="min-w-0 flex-1 truncate font-medium">{issue.title}</span>
    {#if issue.app}
      <span class="shrink-0 rounded-sm bg-muted px-1 py-0.5 text-[0.625rem] text-muted-foreground">
        {issue.app}
      </span>
    {/if}
    <span class="shrink-0 text-[0.6875rem] text-muted-foreground">#{issue.id}</span>
  {/snippet}
</EditorPopupList>
