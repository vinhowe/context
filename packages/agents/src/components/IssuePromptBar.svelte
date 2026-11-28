<script lang="ts">
  import { renderAnnotatedShot, ShotPreview, type NormBox, type ShotMode } from "@context/dev-review";
  import { onMount, untrack } from "svelte";
  import { Button } from "../lib/components/ui/button";
  import { Kbd } from "../lib/components/ui/kbd";
  import { hasIssuePromptContent, type IssuePromptDraft } from "../lib/drafts";
  import { readClipboardImage, type IssuePromptMode, type PromptImage } from "../lib/issues-helpers";
  import { nav } from "../keys/nav.svelte";

  const {
    mode,
    initialDraft = null,
    autoFocus = true,
    focusSeq = 0,
    onDraftChange,
    onCapture,
    onSubmit,
    onCancel,
  }: {
    mode: IssuePromptMode;
    initialDraft?: IssuePromptDraft | null | undefined;
    autoFocus?: boolean | undefined;
    focusSeq?: number | undefined;
    onDraftChange?: ((draft: IssuePromptDraft) => void) | undefined;
    onCapture?: (() => Promise<PromptImage | null>) | undefined;
    onSubmit: (payload: {
      title: string;
      body: string;
      later: boolean;
      blockedBy?: string[];
      image?: PromptImage;
      keepOpen?: boolean;
    }) => Promise<void> | void;
    onCancel: () => void;
  } = $props();

  const seeded = untrack(() => initialDraft);
  let title = $state(seeded?.title ?? "");
  let body = $state(seeded?.body ?? "");
  let later = $state(seeded?.later ?? false);
  let createMore = $state(seeded?.createMore ?? false);
  let blockedBySelected = $state(seeded?.blockedBySelected ?? false);
  let image = $state<PromptImage | null>(seeded?.image ?? null);
  let boxes = $state<NormBox[]>(seeded ? [...seeded.boxes] : []);
  let shotMode = $state<ShotMode>(seeded?.shotMode ?? "highlight");
  let saving = $state(false);
  let formEl: HTMLFormElement | undefined = $state();
  let inputEl: HTMLInputElement | undefined = $state();
  let lastMode = untrack(() => (seeded ? mode : null));

  $effect(() => {
    if (mode === lastMode) return;
    lastMode = mode;
    if (mode.kind === "new") {
      title = "";
      body = "";
      later = mode.defaultLater;
      blockedBySelected = Boolean(mode.blocker && mode.defaultBlocked);
    } else if (mode.kind === "edit") {
      title = mode.title;
      body = mode.body;
      later = false;
      blockedBySelected = false;
    } else {
      title = "";
      body = "";
      later = false;
      blockedBySelected = false;
    }
    image = null;
    boxes = [];
    shotMode = "highlight";
  });

  $effect(() => {
    onDraftChange?.({
      mode,
      title,
      body,
      later,
      createMore,
      blockedBySelected,
      image,
      boxes,
      shotMode,
    });
  });

  $effect(() => {
    if (focusSeq > 0) inputEl?.focus();
  });

  onMount(() => {
    if (autoFocus) inputEl?.focus();
  });

  const dirty = $derived(hasIssuePromptContent({ title, body, image }));

  const heading = $derived(
    mode.kind === "new"
      ? blockedBySelected && mode.blocker
        ? `New issue (blocked by ${mode.blocker.id})`
        : "New issue"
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
        ? "Add a note (paste image to attach)"
        : "Short issue title (paste image to attach)",
  );

  async function handlePaste(event: ClipboardEvent): Promise<void> {
    const pasted = await readClipboardImage(event);
    if (pasted) {
      image = pasted;
      boxes = [];
    }
  }

  async function handleCapture(): Promise<void> {
    if (!onCapture) return;
    const shot = await onCapture();
    if (shot) {
      image = shot;
      boxes = [];
    }
  }

  function resetForNext(): void {
    title = "";
    body = "";
    image = null;
    boxes = [];
    inputEl?.focus();
  }

  function currentBlockerIds(): string[] | undefined {
    return mode.kind === "new" && blockedBySelected && mode.blocker ? [mode.blocker.id] : undefined;
  }

  function buildPayload(baked: PromptImage | undefined, stayOpen: boolean) {
    const blockedBy = currentBlockerIds();
    return {
      title: title.trim(),
      body: body.trim(),
      later,
      ...(blockedBy ? { blockedBy } : {}),
      ...(baked ? { image: baked } : {}),
      ...(stayOpen ? { keepOpen: true } : {}),
    };
  }

  async function submit(keepOpen = false): Promise<void> {
    if (!title.trim() || saving) return;
    const stayOpen = mode.kind === "new" && (keepOpen || createMore);
    saving = true;
    try {
      const baked = image ? await renderAnnotatedShot(image, boxes, shotMode) : undefined;
      await onSubmit(buildPayload(baked, stayOpen));
      if (stayOpen) resetForNext();
      else nav.leaveEditor();
    } finally {
      saving = false;
    }
  }

  function cancel(): void {
    onCancel();
    nav.leaveEditor();
  }

  function cycleTab(event: KeyboardEvent): void {
    if (!formEl) return;
    const nodes = [
      ...formEl.querySelectorAll<HTMLElement>(
        "input:not([disabled]), textarea:not([disabled]), button:not([disabled])",
      ),
    ];
    if (nodes.length === 0) return;
    const idx = nodes.indexOf(document.activeElement as HTMLElement);
    const next = event.shiftKey
      ? idx <= 0
        ? nodes.length - 1
        : idx - 1
      : idx < 0 || idx >= nodes.length - 1
        ? 0
        : idx + 1;
    event.preventDefault();
    nodes[next]?.focus();
  }

  function onKey(event: KeyboardEvent): void {
    if (event.key === "Escape") {
      event.preventDefault();
      if (dirty) nav.leaveEditor();
      else cancel();
    } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void submit(event.shiftKey);
    } else if (event.key === "Tab") {
      cycleTab(event);
    }
  }
</script>

<form
  bind:this={formEl}
  class="border-b bg-card px-4 py-3 text-xs"
  data-form-dialog="true"
  aria-label={heading}
  onsubmit={(e) => {
    e.preventDefault();
    void submit();
  }}
  onkeydown={onKey}
  onpaste={(e) => void handlePaste(e)}
>
  <div class="mb-2 flex items-center justify-between gap-2">
    <span class="font-medium text-foreground">{heading}</span>
    <span class="flex items-center gap-1.5 text-[0.6875rem] text-muted-foreground">
      <Kbd>Tab</Kbd> move <Kbd>⌘V</Kbd> image <Kbd>⌘Enter</Kbd> submit
      {#if mode.kind === "new"}<Kbd>⌘⇧Enter</Kbd> + another{/if}
      <Kbd>Esc</Kbd>
      {dirty ? "leave" : "cancel"}
    </span>
  </div>
  <div class="flex flex-col gap-2">
    <input
      bind:this={inputEl}
      bind:value={title}
      type="text"
      {placeholder}
      class="h-8 w-full rounded-control border bg-background px-2.5 text-xs text-foreground outline-none focus:border-primary"
    />
    {#if mode.kind === "new" || mode.kind === "edit"}
      <textarea
        bind:value={body}
        rows="3"
        placeholder="Optional details (paste image or ⌘Enter to submit)"
        class="w-full resize-y rounded-control border bg-background px-2.5 py-1.5 text-xs text-foreground outline-none focus:border-primary"
      ></textarea>
    {/if}
    {#if image}
      <ShotPreview
        {image}
        {boxes}
        mode={shotMode}
        maxHeightPx={160}
        onBoxesChange={(next: NormBox[]) => (boxes = next)}
        onModeChange={(next: ShotMode) => (shotMode = next)}
        onRemove={() => {
          image = null;
          boxes = [];
        }}
      />
    {/if}
    <div class="flex items-center justify-end gap-2">
      {#if mode.kind === "new"}
        <div class="mr-auto flex flex-wrap items-center gap-3 text-muted-foreground">
          <label class="flex cursor-pointer items-center gap-1.5 select-none">
            <input type="checkbox" bind:checked={createMore} class="accent-primary" />
            <span>Create more</span>
          </label>
          <label class="flex cursor-pointer items-center gap-1.5 select-none">
            <input type="checkbox" bind:checked={later} class="accent-primary" />
            <span>Park for later</span>
          </label>
          {#if mode.blocker}
            <label class="flex cursor-pointer items-center gap-1.5 select-none" title={mode.blocker.title}>
              <input type="checkbox" bind:checked={blockedBySelected} class="accent-primary" />
              <span>Blocked by <span class="font-medium text-foreground">{mode.blocker.id}</span></span>
            </label>
          {/if}
        </div>
      {/if}
      {#if onCapture}
        <Button variant="outline" size="sm" type="button" onclick={() => void handleCapture()}>
          {image ? "Retake shot" : "Shot"}
        </Button>
      {/if}
      <Button variant="ghost" size="sm" type="button" onclick={cancel}>{dirty ? "Discard" : "Cancel"}</Button>
      <Button variant="default" size="sm" type="submit" disabled={saving || !title.trim()}>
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
</form>
