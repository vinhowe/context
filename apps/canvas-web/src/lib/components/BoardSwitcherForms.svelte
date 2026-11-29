<script lang="ts">
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import { tick } from "svelte";
  import { formFocusKey, type SwitcherFormState } from "#lib/board-switcher-model";
  import type { FolderSummary } from "#lib/boards-api";
  import Button from "#lib/components/ui/button/Button.svelte";

  interface Props {
    form: SwitcherFormState;
    folders: FolderSummary[];
    busy: boolean;
    onChange: (next: SwitcherFormState) => void;
    onSubmit: () => void;
    onCancel: () => void;
  }

  const { form, folders, busy, onChange, onSubmit, onCancel }: Props = $props();

  const copyStore = getCopyStore();
  const boardCreatePh = $derived(copyText(copyStore, "boards.create_placeholder"));
  const boardRenamePh = $derived(copyText(copyStore, "boards.rename_placeholder"));
  const tagsPh = $derived(copyText(copyStore, "boards.tags_placeholder"));
  const rootLabel = $derived(copyText(copyStore, "boards.root_folder"));
  const folderCreatePh = $derived(copyText(copyStore, "folders.create_placeholder"));
  const folderRenamePh = $derived(copyText(copyStore, "folders.rename_placeholder"));

  let inputEl: HTMLInputElement | undefined = $state();
  let lastFormKey = "";

  $effect(() => {
    const key = formFocusKey(form);
    if (key === lastFormKey) return;
    lastFormKey = key;
    if (form.kind !== "confirm_delete_board" && form.kind !== "confirm_delete_folder") {
      void tick().then(() => inputEl?.focus());
    }
  });

  function handleSubmit(e: SubmitEvent): void {
    e.preventDefault();
    onSubmit();
  }
</script>

{#if form.kind === "confirm_delete_board" || form.kind === "confirm_delete_folder"}
  <div class="flex items-center justify-between gap-2 rounded-[14px] border border-border bg-muted/60 p-2">
    <span class="text-xs text-foreground">
      {#if form.kind === "confirm_delete_board"}
        <Copy id="boards.delete_confirm" params={{ title: form.board.title }} />
      {:else}
        <Copy id="folders.delete_confirm" params={{ name: form.folder.name }} />
      {/if}
    </span>
    <div class="flex shrink-0 items-center gap-1.5">
      <Button variant="ghost" disabled={busy} onclick={onCancel}>
        <Copy id="boards.cancel" />
      </Button>
      <Button
        data-board-delete-confirm
        variant="outline"
        disabled={busy}
        class="border-destructive/40 text-destructive hover:bg-destructive/10"
        onclick={onSubmit}
      >
        <Copy id="boards.delete_confirm_action" />
      </Button>
    </div>
  </div>
{:else if form.kind === "create_folder" || form.kind === "rename_folder"}
  <form
    class="flex flex-wrap items-center gap-2 rounded-[14px] border border-border bg-muted/40 p-2"
    onsubmit={handleSubmit}
  >
    <input
      bind:this={inputEl}
      data-folder-create-input={form.kind === "create_folder" ? "" : undefined}
      type="text"
      value={form.name}
      placeholder={form.kind === "create_folder" ? folderCreatePh.text : folderRenamePh.text}
      oninput={(e) => onChange({ ...form, name: e.currentTarget.value })}
      class="h-7 min-w-44 flex-1 rounded-control border border-border bg-background px-2 text-xs text-foreground outline-none focus:border-foreground/40 placeholder:text-muted-foreground"
    />
    <Button type="button" variant="ghost" disabled={busy} onclick={onCancel}>
      <Copy id="boards.cancel" />
    </Button>
    <Button type="submit" variant="default" disabled={busy || !form.name.trim()}>
      <Copy id={form.kind === "create_folder" ? "boards.create_submit" : "boards.save"} />
    </Button>
  </form>
{:else}
  <form class="flex flex-col gap-2 rounded-[14px] border border-border bg-muted/40 p-2" onsubmit={handleSubmit}>
    <div class="flex flex-wrap items-center gap-2">
      <input
        bind:this={inputEl}
        data-board-create-input={form.kind === "create_board" ? "" : undefined}
        type="text"
        value={form.title}
        placeholder={form.kind === "create_board" ? boardCreatePh.text : boardRenamePh.text}
        oninput={(e) => onChange({ ...form, title: e.currentTarget.value })}
        class="h-7 min-w-40 flex-1 rounded-control border border-border bg-background px-2 text-xs text-foreground outline-none focus:border-foreground/40 placeholder:text-muted-foreground"
      />
      <select
        aria-label="Folder"
        value={form.folderId ?? ""}
        onchange={(e) => {
          const val = e.currentTarget.value;
          onChange({ ...form, folderId: val ? val : null });
        }}
        class="h-7 rounded-control border border-border bg-background px-2 text-xs text-foreground outline-none focus:border-foreground/40"
      >
        <option value="">{rootLabel.text}</option>
        {#each folders as folder (folder.id)}
          <option value={folder.id}>{folder.name}</option>
        {/each}
      </select>
    </div>
    <div class="flex flex-wrap items-center gap-2">
      <input
        type="text"
        value={form.tagsText}
        placeholder={tagsPh.text}
        oninput={(e) => onChange({ ...form, tagsText: e.currentTarget.value })}
        class="h-7 min-w-40 flex-1 rounded-control border border-border bg-background px-2 text-xs text-foreground outline-none focus:border-foreground/40 placeholder:text-muted-foreground"
      />
      <Button type="button" variant="ghost" disabled={busy} onclick={onCancel}>
        <Copy id="boards.cancel" />
      </Button>
      <Button type="submit" variant="default" disabled={busy}>
        <Copy id={form.kind === "create_board" ? "boards.create_submit" : "boards.save"} />
      </Button>
    </div>
  </form>
{/if}
