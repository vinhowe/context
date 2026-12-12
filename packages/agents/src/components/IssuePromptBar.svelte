<script lang="ts">
  import type { EditorView } from "@codemirror/view";
  import { ShotPreview, type NormBox, type ShotMode } from "@context/dev-review";
  import type { IssueAttachment } from "@context/issues/core";
  import { Button, FloatingSurface, Icon, Kbd, Tooltip, cn, watch } from "@context/ui";
  import { onDestroy, untrack } from "svelte";

  import { nav, type EditorControls } from "../keys/nav.svelte";
  import { copy, plain } from "../lib/copy";
  import { hasIssuePromptContent, type IssuePromptDraft } from "../lib/drafts";
  import {
    EditorPopupController,
    attachPopupKeydown,
    createIssueRefPopup,
    dispatchTextEdit,
  } from "../lib/editorPopup.svelte";
  import {
    ISSUE_APPS,
    filterAppCandidates,
    findActiveAtQuery,
    issueAppSpec,
    type IssueAppId,
    type IssueAppSpec,
  } from "../lib/issueApps";
  import {
    buildAttachmentCandidates,
    citationInsertEdit,
    findActiveImageCiteQuery,
    formatAttachmentCitation,
    imageCiteReplacement,
    issueAssetUrl,
    promptChipAttachments,
    type AttachmentCandidate,
    type TextEdit,
  } from "../lib/issueAttachments";
  import {
    commitTitleExtension,
    initialAppForMode,
    initialTextForMode,
    mentionReplacement,
    promptHeading,
    promptPlaceholder,
    promptSubmitLabel,
    resolveIssueCommit,
  } from "../lib/issueCommit";
  import {
    appendPastedShot,
    buildLocalPreviewMap,
    prepareSubmitPayload,
    promptIssueId,
    revokePreviewUrls,
    toDraftAttachments,
    type ActiveShotState,
    type TrackedPendingAttachment,
  } from "../lib/issuePromptHelpers";
  import {
    readClipboardImage,
    readImageFile,
    type IssuePromptMode,
    type IssuePromptSubmitPayload,
    type PromptImage,
  } from "../lib/issues-helpers";
  import { issuesStore } from "../lib/issues.svelte";
  import AppIcon from "./AppIcon.svelte";
  import Editor from "./Editor.svelte";
  import EditorPopupList from "./EditorPopupList.svelte";
  import IssueRefPicker from "./IssueRefPicker.svelte";
  import Text from "./Text.svelte";

  const {
    mode,
    initialDraft = null,
    autoFocus = true,
    focusSeq = 0,
    onDraftChange,
    onCapture,
    onCiteReady,
    onSubmit,
    onCancel,
  }: {
    mode: IssuePromptMode;
    initialDraft?: IssuePromptDraft | null | undefined;
    autoFocus?: boolean | undefined;
    focusSeq?: number | undefined;
    onDraftChange?: ((draft: IssuePromptDraft) => void) | undefined;
    onCapture?: (() => Promise<PromptImage | null>) | undefined;
    onCiteReady?: ((insert: ((att: IssueAttachment) => void) | undefined) => void) | undefined;
    onSubmit: (payload: IssuePromptSubmitPayload) => Promise<void> | void;
    onCancel: () => void;
  } = $props();

  const seeded = untrack(() => initialDraft);
  let text = $state(seeded?.text ?? untrack(() => initialTextForMode(mode)));
  let app = $state<IssueAppId | null>(seeded ? seeded.app : untrack(() => initialAppForMode(mode)));
  let later = $state(seeded?.later ?? untrack(() => (mode.kind === "new" ? mode.defaultLater : false)));
  let createMore = $state(seeded?.createMore ?? false);
  let blockedBySelected = $state(
    seeded?.blockedBySelected ?? untrack(() => mode.kind === "new" && Boolean(mode.blocker && mode.defaultBlocked)),
  );
  let pendingAttachments = $state<TrackedPendingAttachment[]>(
    (seeded?.attachments ?? []).map((att) => ({ ...att, uploaded: true })),
  );
  let image = $state<PromptImage | null>(seeded?.image ?? null);
  let activeShotKey = $state<{ readonly sha: string; readonly ext: string } | null>(null);
  let boxes = $state<NormBox[]>(seeded ? [...seeded.boxes] : []);
  let shotMode = $state<ShotMode>(seeded?.shotMode ?? "highlight");
  let saving = $state(false);
  let lastMode = untrack(() => mode);
  let editor: EditorControls | undefined = $state();
  let editorView: EditorView | undefined;
  let wrapEl: HTMLDivElement | undefined = $state();
  let formEl: HTMLFormElement | undefined = $state();
  let appMenuOpen = $state(false);
  let appMenuEl: HTMLDivElement | undefined = $state();

  const isCommitMode = $derived(mode.kind === "new" || mode.kind === "edit");
  const currentIssueId = $derived(promptIssueId(mode));
  const chipAttachments = $derived(promptChipAttachments(currentIssueId, issuesStore.byId, pendingAttachments));
  const localPreviewMap = $derived(buildLocalPreviewMap(pendingAttachments));
  const dirty = $derived(hasIssuePromptContent({ text, image, attachments: pendingAttachments }));
  const heading = $derived(promptHeading(mode, blockedBySelected));
  const placeholder = $derived(promptPlaceholder(mode));
  const submitLabel = $derived(promptSubmitLabel(mode, later));
  const canSubmit = $derived(!saving && resolveIssueCommit(text, isCommitMode, app).title.length > 0);
  const activeAppSpec = $derived(app ? issueAppSpec(app) : null);

  function applyEdit(edit: TextEdit): void {
    if (editorView) dispatchTextEdit(editorView, edit, (next) => (text = next));
    else text = `${text.slice(0, edit.from)}${edit.insert}${text.slice(edit.to)}`;
  }

  const citePopup = new EditorPopupController<AttachmentCandidate>({
    finder: findActiveImageCiteQuery,
    getView: () => editorView,
    getWrap: () => wrapEl,
    getCandidates: (q) => buildAttachmentCandidates(currentIssueId, issuesStore.byId, pendingAttachments, q),
    onPick: (item, active) => applyEdit(imageCiteReplacement(active, formatAttachmentCitation(item))),
    size: { width: 288, maxHeight: 260 },
  });

  const mentionPopup = new EditorPopupController<IssueAppSpec>({
    finder: findActiveAtQuery,
    getView: () => editorView,
    getWrap: () => wrapEl,
    isEnabled: () => isCommitMode,
    getCandidates: filterAppCandidates,
    onPick: (spec, active, doc) => {
      app = spec.id;
      if (editorView) applyEdit(mentionReplacement(doc, active, spec.mention));
    },
    size: { width: 220, maxHeight: 260 },
  });

  const issueRefs = createIssueRefPopup({
    getView: () => editorView,
    getWrap: () => wrapEl,
    getCurrentIssueId: () => currentIssueId,
    applyEdit,
  });

  const commitExtensions = [commitTitleExtension, mentionPopup.extension, citePopup.extension, ...issueRefs.extensions];
  const noteExtensions = [citePopup.extension, ...issueRefs.extensions];

  const resolveImageUrl = (address: string): string | undefined =>
    issueAssetUrl(address, issuesStore.baseUrl, localPreviewMap);

  function thumbUrl(item: AttachmentCandidate): string {
    if (item.previewUrl) return item.previewUrl;
    return `${issuesStore.baseUrl.trim().replace(/\/+$/, "")}/issues/assets/${item.name}`;
  }

  function clearPopups(): void {
    mentionPopup.clear();
    citePopup.clear();
    issueRefs.popup.clear();
  }

  function resetDraftImages(): void {
    revokePreviewUrls(pendingAttachments);
    pendingAttachments = [];
    [image, activeShotKey, boxes] = [null, null, []];
  }

  const currentActiveShot = (): ActiveShotState | null =>
    image && activeShotKey ? { image, sha: activeShotKey.sha, ext: activeShotKey.ext, boxes, shotMode } : null;

  function citeAttachment(att: {
    readonly sha: string;
    readonly ext: string;
    readonly caption?: string | undefined;
  }): void {
    const doc = editorView ? editorView.state.doc.toString() : text;
    const sel = editorView ? editorView.state.selection.main : { from: doc.length, to: doc.length };
    applyEdit(citationInsertEdit(doc, sel, formatAttachmentCitation(att), isCommitMode));
  }

  async function addPastedImage(img: PromptImage): Promise<void> {
    const res = await appendPastedShot(text, pendingAttachments, currentActiveShot(), img);
    pendingAttachments = [...res.pending];
    if (res.text !== text) {
      text = res.text;
      editor?.setText(res.text);
    }
    [image, activeShotKey, boxes] = [img, { sha: res.entry.sha, ext: res.entry.ext }, []];
    citeAttachment(res.entry);
  }

  function removePending(name: string): void {
    const victim = pendingAttachments.find((p) => `${p.sha}.${p.ext}` === name);
    if (victim) revokePreviewUrls([victim]);
    pendingAttachments = pendingAttachments.filter((p) => `${p.sha}.${p.ext}` !== name);
    if (activeShotKey && `${activeShotKey.sha}.${activeShotKey.ext}` === name) {
      [image, activeShotKey, boxes] = [null, null, []];
    }
  }

  function removeActiveShot(): void {
    if (activeShotKey) removePending(`${activeShotKey.sha}.${activeShotKey.ext}`);
    else [image, boxes] = [null, []];
  }

  function handleFormKey(event: KeyboardEvent): void {
    if (event.target instanceof Element && event.target.closest(".cm-editor")) return;
    if (event.key === "Escape") {
      event.preventDefault();
      handleLeave();
    } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void submitText(text, event.shiftKey);
    }
  }

  watch(
    () => mode,
    (nextMode) => {
      if (nextMode === lastMode) return;
      lastMode = nextMode;
      const nextText = initialTextForMode(nextMode);
      text = nextText;
      app = initialAppForMode(nextMode);
      later = nextMode.kind === "new" ? nextMode.defaultLater : false;
      blockedBySelected = nextMode.kind === "new" ? Boolean(nextMode.blocker && nextMode.defaultBlocked) : false;
      resetDraftImages();
      shotMode = "highlight";
      clearPopups();
      editor?.setText(nextText);
      if (autoFocus) editor?.enter();
    },
  );

  watch(
    () => appMenuOpen,
    (isOpen) => {
      if (!isOpen) return;
      const onPointerDown = (event: PointerEvent) => {
        if (appMenuEl && event.target instanceof Node && !appMenuEl.contains(event.target)) appMenuOpen = false;
      };
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          appMenuOpen = false;
        }
      };
      window.addEventListener("pointerdown", onPointerDown, true);
      window.addEventListener("keydown", onKeyDown, true);
      return () => {
        window.removeEventListener("pointerdown", onPointerDown, true);
        window.removeEventListener("keydown", onKeyDown, true);
      };
    },
  );

  watch(
    () => wrapEl,
    (el) => attachPopupKeydown(el, [citePopup, mentionPopup, issueRefs.popup]),
  );
  $effect(() => issueRefs.syncLive());
  $effect(() => {
    const attachments = toDraftAttachments(pendingAttachments);
    onDraftChange?.({ mode, text, app, later, createMore, blockedBySelected, image, attachments, boxes, shotMode });
  });
  watch(
    () => focusSeq,
    (seq) => {
      if (seq > 0) editor?.enter();
    },
  );
  $effect(() => {
    onCiteReady?.(citeAttachment);
    return () => onCiteReady?.(undefined);
  });
  onDestroy(() => revokePreviewUrls(pendingAttachments));

  async function handleFormPaste(event: ClipboardEvent): Promise<void> {
    if (event.target instanceof Element && event.target.closest(".cm-editor")) return;
    const pasted = await readClipboardImage(event);
    if (pasted) await addPastedImage(pasted);
  }

  function clearStayOpenDraft(): void {
    text = "";
    resetDraftImages();
    clearPopups();
    editor?.setText("");
    editor?.enter();
  }

  async function submitText(raw: string, keepOpen: boolean): Promise<boolean> {
    if (saving || !resolveIssueCommit(raw, isCommitMode, app).title) return false;
    const stayOpen = mode.kind === "new" && (keepOpen || createMore);
    saving = true;
    try {
      const payload = await prepareSubmitPayload({
        mode,
        raw,
        app,
        later,
        blockedBySelected,
        stayOpen,
        pending: pendingAttachments,
        activeShot: currentActiveShot(),
      });
      if (!stayOpen) nav.leaveEditor();
      await onSubmit(payload);
      if (stayOpen) clearStayOpenDraft();
      return false;
    } finally {
      saving = false;
    }
  }

  function cancel(): void {
    nav.leaveEditor();
    onCancel();
  }

  function handleLeave(): void {
    if (dirty) nav.leaveEditor();
    else cancel();
  }

  watch(
    () => formEl,
    (form) => {
      if (!form) return;
      form.addEventListener("keydown", handleFormKey);
      return () => form.removeEventListener("keydown", handleFormKey);
    },
  );
</script>

<form
  bind:this={formEl}
  class="min-w-0 border-b bg-card px-(--issues-px) py-2.5 text-xs @[47.5rem]:py-3"
  data-form-dialog="true"
  aria-label={heading}
  onsubmit={(e) => {
    e.preventDefault();
    void submitText(text, false);
  }}
  onpaste={(e) => void handleFormPaste(e)}
>
  <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
    <span class="font-medium text-foreground">{heading}</span>
    <span class="flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
      {#if isCommitMode}<Kbd>@</Kbd> <Text text={copy("agents.issues.hint_app")} />{/if}
      <Kbd>#</Kbd>
      <Text text={copy("agents.issues.hint_issue")} />
      <Kbd>![</Kbd>
      <Text text={copy("agents.issues.hint_cite")} />
      <Kbd>⌘V</Kbd>
      <Text text={copy("agents.issues.hint_image")} />
      <Kbd>⌘Enter</Kbd>
      <Text text={copy("agents.issues.hint_submit")} />
      {#if mode.kind === "new"}<Kbd>⌘⇧Enter</Kbd> <Text text={copy("agents.issues.hint_another")} />{/if}
      <Kbd>Esc</Kbd>
      {dirty ? "leave" : "cancel"}
    </span>
  </div>
  <div class="flex flex-col gap-2">
    <div class="relative" bind:this={wrapEl}>
      {#key mode.kind}
        <Editor
          initial={text}
          {placeholder}
          markdown={true}
          {resolveImageUrl}
          extraExtensions={isCommitMode ? commitExtensions : noteExtensions}
          onChange={(next: string) => (text = next)}
          onSubmit={(raw: string) => submitText(raw, false)}
          onAlternateSubmit={mode.kind === "new" ? (raw: string) => submitText(raw, true) : undefined}
          onPasteImage={async (file: File) => addPastedImage(await readImageFile(file))}
          onLeave={handleLeave}
          onViewReady={(v: EditorView) => (editorView = v)}
          onready={(controls: EditorControls) => {
            editor = controls;
            if (autoFocus) controls.enter();
          }}
        />
      {/key}
      {#if citePopup.isOpen}
        <EditorPopupList
          popup={citePopup}
          ariaLabel="Cite image attachment"
          pickerKind="attachment-cite"
          surfaceClass="w-72"
          itemClass="px-1.5 py-1"
          pickHint="cite"
          keyOf={(entry: AttachmentCandidate) => entry.name}
          labelOf={(entry: AttachmentCandidate) =>
            entry.issueTitle ? `${entry.label} (${entry.issueId}: ${entry.issueTitle})` : entry.label}
        >
          {#snippet item(entry: AttachmentCandidate)}
            <img
              src={thumbUrl(entry)}
              alt=""
              class="size-7 shrink-0 rounded-xs border bg-muted/40 object-cover"
              loading="lazy"
            />
            <div class="min-w-0 flex-1">
              <div class="truncate font-medium">{entry.label}</div>
              {#if entry.source === "other" && entry.issueTitle}
                <div class="truncate text-3xs text-muted-foreground">{entry.issueTitle}</div>
              {/if}
            </div>
            <span
              class={cn(
                "shrink-0 rounded-sm px-1.5 py-0.5 text-3xs",
                entry.source === "current"
                  ? "bg-primary/15 text-primary"
                  : entry.source === "pending"
                    ? "bg-success/15 text-success"
                    : "bg-muted font-mono text-muted-foreground",
              )}
            >
              {entry.source === "pending"
                ? "pasted"
                : entry.source === "current"
                  ? "this issue"
                  : (entry.issueId ?? "other")}
            </span>
          {/snippet}
        </EditorPopupList>
      {:else if mentionPopup.isOpen}
        <EditorPopupList
          popup={mentionPopup}
          ariaLabel="Mention sub-service"
          pickerKind="app-mention"
          surfaceClass="min-w-52"
          keyOf={(spec: IssueAppSpec) => spec.id}
        >
          {#snippet item(spec: IssueAppSpec)}
            <AppIcon id={spec.id} class="size-3.5 shrink-0 text-muted-foreground" />
            <span class="font-medium">{spec.label}</span>
            <span class="ml-auto text-2xs text-muted-foreground">{spec.mention}</span>
          {/snippet}
        </EditorPopupList>
      {:else if issueRefs.popup.isOpen}
        <IssueRefPicker popup={issueRefs.popup} />
      {/if}
    </div>

    {#if chipAttachments.length > 0}
      <div class="flex flex-wrap items-center gap-1.5" data-attachment-cite-strip="true">
        <span class="inline-flex items-center gap-1 text-2xs text-muted-foreground">
          <Icon name="image" class="size-3 shrink-0" />
          <Text text={copy("agents.issues.cite")} />
        </span>
        {#each chipAttachments as chip (chip.name)}
          <div class="inline-flex items-center rounded-control border bg-muted/40 transition-colors hover:border-ring">
            <Tooltip label={`Insert ${formatAttachmentCitation(chip)}`} side="top">
              <button
                type="button"
                tabindex={-1}
                data-attachment-chip={chip.name}
                onclick={() => citeAttachment(chip)}
                class="inline-flex items-center gap-1.5 px-1.5 py-0.5 text-2xs text-foreground hover:text-primary"
              >
                <img
                  src={thumbUrl(chip)}
                  alt=""
                  class="size-4 shrink-0 rounded-xs border bg-background object-cover"
                  loading="lazy"
                />
                <span class="max-w-28 truncate">{chip.label}</span>
              </button>
            </Tooltip>
            {#if chip.source === "pending"}
              <Tooltip label="Remove pasted attachment" side="top">
                <button
                  type="button"
                  tabindex={-1}
                  aria-label={`Remove ${chip.label}`}
                  onclick={() => removePending(chip.name)}
                  class="border-l px-1 py-0.5 text-muted-foreground hover:text-destructive"
                >
                  <Icon name="x" class="size-2.5" />
                </button>
              </Tooltip>
            {/if}
          </div>
        {/each}
      </div>
    {/if}

    {#if image}
      <ShotPreview
        {image}
        {boxes}
        mode={shotMode}
        maxHeightPx={160}
        onBoxesChange={(next: NormBox[]) => (boxes = next)}
        onModeChange={(next: ShotMode) => (shotMode = next)}
        onRemove={removeActiveShot}
      />
    {/if}

    <div class="flex flex-wrap items-center justify-end gap-2">
      {#if isCommitMode}
        <div class="mr-auto flex flex-wrap items-center gap-3 text-muted-foreground">
          <div class="relative inline-flex items-center" bind:this={appMenuEl}>
            {#if activeAppSpec}
              <div
                data-app-pill={activeAppSpec.id}
                class="inline-flex h-6 items-center overflow-hidden rounded-control border border-primary/40 bg-primary/10 text-xs text-foreground"
              >
                <button
                  type="button"
                  aria-haspopup="listbox"
                  aria-expanded={appMenuOpen}
                  onclick={() => (appMenuOpen = !appMenuOpen)}
                  class="inline-flex h-full items-center gap-1.5 px-2 font-medium transition-colors hover:bg-primary/15"
                >
                  <AppIcon id={activeAppSpec.id} class="size-3 shrink-0 text-primary" />
                  <span>{activeAppSpec.label}</span>
                </button>
                <button
                  type="button"
                  aria-label={plain(copy("agents.issues.app_clear_label"))}
                  onclick={() => {
                    app = null;
                    appMenuOpen = false;
                  }}
                  class="inline-flex h-full items-center border-l border-primary/25 px-1.5 text-muted-foreground transition-colors hover:bg-primary/15 hover:text-foreground"
                >
                  <Icon name="x" class="size-3" />
                </button>
              </div>
            {:else}
              <button
                type="button"
                data-app-pill="none"
                aria-haspopup="listbox"
                aria-expanded={appMenuOpen}
                onclick={() => (appMenuOpen = !appMenuOpen)}
                class="inline-flex h-6 items-center gap-1 rounded-control border border-dashed bg-background px-2 text-xs text-muted-foreground transition-colors hover:border-foreground/40 hover:text-foreground"
              >
                <Icon name="at-sign" class="size-3 shrink-0" />
                <Text text={copy("agents.issues.app_button")} />
                <Icon name="chevron-down" class="size-3 shrink-0 opacity-70" />
              </button>
            {/if}

            {#if appMenuOpen}
              <FloatingSurface
                kind="menu"
                role="listbox"
                aria-label={plain(copy("agents.issues.app_choose_label"))}
                class="absolute bottom-full left-0 z-30 mb-1 min-w-44 text-xs"
              >
                {#each ISSUE_APPS as spec (spec.id)}
                  {@const selected = app === spec.id}
                  <button
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onclick={() => {
                      app = selected ? null : spec.id;
                      appMenuOpen = false;
                    }}
                    class={cn(
                      "flex w-full items-center gap-2 rounded-control px-2 py-1 text-left transition-colors",
                      selected ? "bg-pod-hover font-medium text-foreground" : "text-foreground hover:bg-pod-hover",
                    )}
                  >
                    <AppIcon id={spec.id} class="size-3.5 shrink-0 text-muted-foreground" />
                    <span>{spec.label}</span>
                    <span class="ml-auto text-2xs text-muted-foreground">{spec.mention}</span>
                    {#if selected}<Icon name="check" class="size-3 shrink-0 text-primary" />{/if}
                  </button>
                {/each}
              </FloatingSurface>
            {/if}
          </div>

          {#if mode.kind === "new"}
            <label class="flex cursor-pointer items-center gap-1.5 select-none">
              <input type="checkbox" bind:checked={createMore} class="accent-primary" />
              <Text text={copy("agents.issues.create_more")} />
            </label>
            <label class="flex cursor-pointer items-center gap-1.5 select-none">
              <input type="checkbox" bind:checked={later} class="accent-primary" />
              <Text text={copy("agents.issues.park_for_later")} />
            </label>
            {#if mode.blocker}
              <Tooltip label={mode.blocker.title} side="top">
                <label class="flex cursor-pointer items-center gap-1.5 select-none">
                  <input type="checkbox" bind:checked={blockedBySelected} class="accent-primary" />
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
        <Button
          variant="outline"
          size="sm"
          type="button"
          onclick={() => void onCapture().then((shot) => shot && addPastedImage(shot))}
        >
          {#if image !== null}
            <Icon name="plus" class="size-3.5" />
            <Text text={copy("agents.issues.add_shot")} />
          {:else}
            <Text text={copy("agents.issues.shot")} />
          {/if}
        </Button>
      {/if}
      <Button variant="ghost" size="sm" type="button" onclick={cancel}>{dirty ? "Discard" : "Cancel"}</Button>
      <Button variant="default" size="sm" type="submit" disabled={!canSubmit}>{submitLabel}</Button>
    </div>
  </div>
</form>
