<script lang="ts">
  import type { ProjectEntry } from "@t3tools/contracts";
  import { Icon } from "@context/ui";

  import { splitEntryPath, type SlashMenuItem } from "../lib/composerMentions";
  import type { ComposerMentionPopups } from "../lib/composerPopups.svelte";
  import { copy, plain } from "../lib/copy";
  import EditorPopupList from "./EditorPopupList.svelte";
  import Text from "./Text.svelte";

  const { popups }: { popups: ComposerMentionPopups } = $props();
  const SKILL_PREFIX = "/skill:";
</script>

{#if popups.files.isOpen}
  <EditorPopupList
    popup={popups.files}
    ariaLabel={plain(copy("agents.composer.file_mentions_label"))}
    pickerKind="file-mention"
    surfaceClass="w-96 max-w-[calc(100vw-2rem)]"
    keyOf={(entry: ProjectEntry) => `${entry.kind}:${entry.path}`}
    labelOf={(entry: ProjectEntry) => entry.path}
    loading={popups.filesLoading}
    loadingText={copy("agents.composer.searching_files")}
    emptyText={copy("agents.composer.no_files")}
  >
    {#snippet item(entry: ProjectEntry)}
      {@const parts = splitEntryPath(entry.path)}
      <Icon
        name={entry.kind === "directory" ? "folder" : "file-text"}
        class="size-3.5 shrink-0 text-muted-foreground"
      />
      <span class="max-w-48 shrink-0 truncate font-medium">{parts.basename}</span>
      {#if parts.dir}
        <span class="min-w-0 flex-1 truncate text-2xs text-muted-foreground">{parts.dir}</span>
      {/if}
    {/snippet}
  </EditorPopupList>
{:else if popups.slash.isOpen}
  <EditorPopupList
    popup={popups.slash}
    ariaLabel={plain(copy("agents.composer.slash_commands_label"))}
    pickerKind="slash-command"
    surfaceClass="w-96 max-w-[calc(100vw-2rem)]"
    keyOf={(entry: SlashMenuItem) => entry.id}
    labelOf={(entry: SlashMenuItem) => (entry.kind === "command" ? entry.label : `/skill:${entry.name}`)}
    loading={popups.slashLoading}
    loadingText={copy("agents.composer.scanning_skills")}
    emptyText={copy("agents.composer.no_commands")}
  >
    {#snippet item(entry: SlashMenuItem)}
      <Icon name={entry.kind === "command" ? "terminal" : "puzzle"} class="size-3.5 shrink-0 text-muted-foreground" />
      <span class="max-w-44 shrink-0 truncate font-medium">
        {#if entry.kind === "command"}
          {entry.label}
        {:else}
          <span class="text-muted-foreground">{SKILL_PREFIX}</span>{entry.displayName}
        {/if}
      </span>
      <span class="min-w-0 flex-1 truncate text-2xs text-muted-foreground">
        {#if entry.description}
          {entry.description}
        {:else if entry.kind === "command"}
          <Text text={copy("agents.composer.run_command")} />
        {:else if entry.scope}
          <Text text={copy("agents.composer.skill_scope", { scope: entry.scope })} />
        {:else}
          <Text text={copy("agents.composer.run_skill")} />
        {/if}
      </span>
    {/snippet}
  </EditorPopupList>
{:else if popups.skills.isOpen}
  <EditorPopupList
    popup={popups.skills}
    ariaLabel={plain(copy("agents.composer.slash_commands_label"))}
    pickerKind="slash-command"
    surfaceClass="w-96 max-w-[calc(100vw-2rem)]"
    keyOf={(entry: SlashMenuItem) => entry.id}
    labelOf={(entry: SlashMenuItem) => `$${entry.name}`}
    loading={popups.slashLoading}
    loadingText={copy("agents.composer.scanning_skills")}
    emptyText={copy("agents.composer.no_commands")}
  >
    {#snippet item(entry: SlashMenuItem)}
      <Icon name="puzzle" class="size-3.5 shrink-0 text-muted-foreground" />
      <span class="max-w-44 shrink-0 truncate font-medium">
        {entry.kind === "skill" ? entry.displayName : entry.name}
      </span>
      <span class="min-w-0 flex-1 truncate text-2xs text-muted-foreground">
        {#if entry.description}
          {entry.description}
        {:else if entry.kind === "skill" && entry.scope}
          <Text text={copy("agents.composer.skill_scope", { scope: entry.scope })} />
        {:else}
          <Text text={copy("agents.composer.run_skill")} />
        {/if}
      </span>
    {/snippet}
  </EditorPopupList>
{/if}
