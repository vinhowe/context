<script lang="ts">
  import { Button, Icon, Kbd } from "@context/ui";
  import { copy, type Text as Shown } from "../lib/copy";
  import type { FormRowSpec } from "../lib/formItems";
  import FormRow from "./FormRow.svelte";
  import Text from "./Text.svelte";

  const {
    rows,
    cursor,
    active,
    hasProviders,
    entryTitle,
    chosen,
    onpick,
    onSetupProviders,
  }: {
    rows: readonly FormRowSpec[];
    cursor: string | null;
    active: boolean;
    hasProviders: boolean;
    entryTitle?: string | undefined;
    chosen: (row: FormRowSpec) => { readonly label: Shown; readonly detail?: Shown | undefined } | undefined;
    onpick: (id: string) => void;
    onSetupProviders?: (() => void) | undefined;
  } = $props();
</script>

<div class="mx-auto flex w-full min-w-0 max-w-3xl flex-col gap-3 px-4 py-4 sm:px-6 sm:py-5">
  {#if entryTitle}
    <div class="flex items-center gap-2 rounded-control border bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
      <Icon name="link" class="size-3.5 shrink-0" />
      <span class="shrink-0"><Text text={copy("agents.form.linked_entry")} /></span>
      <span class="truncate font-medium text-foreground">{entryTitle}</span>
    </div>
  {/if}
  <div class="overflow-hidden rounded-panel border bg-card">
    {#each rows as rowItem, index (rowItem.id)}
      <FormRow
        id={rowItem.id}
        label={rowItem.label}
        chosen={chosen(rowItem)}
        keyName={rowItem.key}
        first={index === 0}
        cursor={rowItem.id === cursor}
        {active}
        onpick={() => onpick(rowItem.id)}
      />
    {/each}
  </div>
  {#if !hasProviders}
    <div class="flex flex-wrap items-center justify-between gap-2 rounded-control border bg-muted/30 px-3 py-2">
      <p class="text-xs text-muted-foreground"><Text text={copy("agents.form.no_providers")} /></p>
      {#if onSetupProviders}
        <Button size="sm" variant="outline" tabindex={-1} onclick={onSetupProviders}>
          <Icon name="settings" class="size-3.5" />
          <Text text={copy("agents.form.setup_providers")} />
          <Kbd>S</Kbd>
        </Button>
      {/if}
    </div>
  {/if}
  <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-2xs text-muted-foreground">
    <span class="flex items-center gap-1">
      {#each rows as rowItem (rowItem.id)}<Kbd>{rowItem.key}</Kbd>{/each}<Text text={copy("agents.picker.or")} /><Kbd>
        Enter
      </Kbd><Text text={copy("agents.form.hint_pick")} />
    </span>
    <span class="flex items-center gap-1"><Kbd>A</Kbd><Text text={copy("agents.form.hint_add")} /></span>
    <span class="flex items-center gap-1"><Kbd>S</Kbd><Text text={copy("agents.form.hint_providers")} /></span>
    <span class="flex items-center gap-1"><Kbd>i</Kbd><Text text={copy("agents.form.hint_write")} /></span>
  </div>
</div>
