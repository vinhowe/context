<script lang="ts">
  import { onMount } from "svelte";
  import { Button } from "../lib/components/ui/button";
  import { Kbd } from "../lib/components/ui/kbd";
  import type { IssuePromptMode } from "../lib/issues-helpers";
  import { nav } from "../keys/nav.svelte";

  const {
    mode,
    onSubmit,
    onCancel,
  }: {
    mode: IssuePromptMode;
    onSubmit: (payload: { title: string; body: string; later: boolean }) => Promise<void> | void;
    onCancel: () => void;
  } = $props();

  let title = $state("");
  let body = $state("");
  let later = $state(false);
  let saving = $state(false);
  let inputEl: HTMLInputElement | undefined = $state();

  $effect(() => {
    if (mode.kind === "new") {
      title = "";
      body = "";
      later = mode.defaultLater;
    } else if (mode.kind === "edit") {
      title = mode.title;
      body = mode.body;
      later = false;
    } else {
      title = "";
      body = "";
      later = false;
    }
  });

  onMount(() => {
    inputEl?.focus();
  });

  const heading = $derived(
    mode.kind === "new"
      ? "New issue"
      : mode.kind === "edit"
        ? `Edit ${mode.issueId}`
        : mode.kind === "reject"
          ? `Reject ${mode.issueId} (${mode.title})`
          : `Note on ${mode.issueId}`,
  );

  const placeholder = $derived(
    mode.kind === "reject"
      ? "Reason for reopening (shown on downstream work)"
      : mode.kind === "note"
        ? "Add a note"
        : "Short issue title",
  );

  async function submit(): Promise<void> {
    if (!title.trim() || saving) return;
    saving = true;
    try {
      await onSubmit({ title: title.trim(), body: body.trim(), later });
      nav.leaveEditor();
    } finally {
      saving = false;
    }
  }

  function cancel(): void {
    onCancel();
    nav.leaveEditor();
  }

  function onKey(event: KeyboardEvent): void {
    if (event.key === "Escape") {
      event.preventDefault();
      cancel();
    } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey || event.target === inputEl)) {
      event.preventDefault();
      void submit();
    }
  }
</script>

<div class="border-b bg-card px-4 py-3 text-xs" role="form" aria-label={heading}>
  <div class="mb-2 flex items-center justify-between gap-2">
    <span class="font-medium text-foreground">{heading}</span>
    <span class="flex items-center gap-1.5 text-[0.6875rem] text-muted-foreground">
      <Kbd>Enter</Kbd> save <Kbd>Esc</Kbd> cancel
    </span>
  </div>
  <div class="flex flex-col gap-2">
    <input
      bind:this={inputEl}
      bind:value={title}
      type="text"
      {placeholder}
      onkeydown={onKey}
      class="h-8 w-full rounded-control border bg-background px-2.5 text-xs text-foreground outline-none focus:border-primary"
    />
    {#if mode.kind === "new" || mode.kind === "edit"}
      <textarea
        bind:value={body}
        rows="3"
        placeholder="Optional details (Ctrl/Cmd+Enter to save)"
        onkeydown={onKey}
        class="w-full resize-y rounded-control border bg-background px-2.5 py-1.5 text-xs text-foreground outline-none focus:border-primary"
      ></textarea>
    {/if}
    <div class="flex items-center justify-end gap-2">
      {#if mode.kind === "new"}
        <label class="mr-auto flex cursor-pointer items-center gap-1.5 text-muted-foreground select-none">
          <input type="checkbox" bind:checked={later} class="accent-primary" />
          <span>Park for later</span>
        </label>
      {/if}
      <Button variant="ghost" size="sm" tabindex={-1} onclick={cancel}>Cancel</Button>
      <Button
        variant="default"
        size="sm"
        tabindex={-1}
        disabled={saving || !title.trim()}
        onclick={() => void submit()}
      >
        {mode.kind === "reject"
          ? "Reopen"
          : mode.kind === "note"
            ? "Add note"
            : mode.kind === "edit"
              ? "Save"
              : later
                ? "Park"
                : "Create"}
      </Button>
    </div>
  </div>
</div>
