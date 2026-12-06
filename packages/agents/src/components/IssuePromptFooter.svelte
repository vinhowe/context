<script lang="ts">
  import { Button, Icon, Tooltip } from "@context/ui";
  import { copy } from "../lib/copy";
  import type { IssueAppId } from "../lib/issueApps";
  import type { IssuePromptMode } from "../lib/issues-helpers";
  import AppPillSelect from "./AppPillSelect.svelte";
  import Text from "./Text.svelte";

  const {
    mode,
    app,
    createMore,
    later,
    blockedBySelected,
    dirty,
    hasImage,
    canSubmit,
    submitLabel,
    onAppChange,
    onCreateMoreChange,
    onLaterChange,
    onBlockedChange,
    onCapture,
    onCancel,
  }: {
    mode: IssuePromptMode;
    app: IssueAppId | null;
    createMore: boolean;
    later: boolean;
    blockedBySelected: boolean;
    dirty: boolean;
    hasImage: boolean;
    canSubmit: boolean;
    submitLabel: string;
    onAppChange: (next: IssueAppId | null) => void;
    onCreateMoreChange: (next: boolean) => void;
    onLaterChange: (next: boolean) => void;
    onBlockedChange: (next: boolean) => void;
    onCapture?: (() => void) | undefined;
    onCancel: () => void;
  } = $props();

  const isCommitMode = $derived(mode.kind === "new" || mode.kind === "edit");
</script>

<div class="flex flex-wrap items-center justify-end gap-2">
  {#if isCommitMode}
    <div class="mr-auto flex flex-wrap items-center gap-3 text-muted-foreground">
      <AppPillSelect value={app} onChange={onAppChange} />
      {#if mode.kind === "new"}
        <label class="flex cursor-pointer items-center gap-1.5 select-none">
          <input
            type="checkbox"
            checked={createMore}
            onchange={(e) => onCreateMoreChange(e.currentTarget.checked)}
            class="accent-primary"
          />
          <Text text={copy("agents.issues.create_more")} />
        </label>
        <label class="flex cursor-pointer items-center gap-1.5 select-none">
          <input
            type="checkbox"
            checked={later}
            onchange={(e) => onLaterChange(e.currentTarget.checked)}
            class="accent-primary"
          />
          <Text text={copy("agents.issues.park_for_later")} />
        </label>
        {#if mode.blocker}
          <Tooltip label={mode.blocker.title} side="top">
            <label class="flex cursor-pointer items-center gap-1.5 select-none">
              <input
                type="checkbox"
                checked={blockedBySelected}
                onchange={(e) => onBlockedChange(e.currentTarget.checked)}
                class="accent-primary"
              />
              <span>
                <Text text={copy("agents.issues.blocked_by_prefix")} />
                <span class="font-medium text-foreground">{mode.blocker.id}</span>
              </span>
            </label>
          </Tooltip>
        {/if}
      {/if}
    </div>
  {/if}
  {#if onCapture}
    <Button variant="outline" size="sm" type="button" onclick={onCapture}>
      {#if hasImage}
        <Icon name="plus" class="size-3.5" />
        <Text text={copy("agents.issues.add_shot")} />
      {:else}
        <Text text={copy("agents.issues.shot")} />
      {/if}
    </Button>
  {/if}
  <Button variant="ghost" size="sm" type="button" onclick={onCancel}>{dirty ? "Discard" : "Cancel"}</Button>
  <Button variant="default" size="sm" type="submit" disabled={!canSubmit}>{submitLabel}</Button>
</div>
