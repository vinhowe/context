<script lang="ts">
  import { ShotPreview, type NormBox, type ShotMode } from "@context/dev-review";
  import type { IssueAttachment } from "@context/issues/core";
  import { onDestroy, untrack } from "svelte";

  import { nav } from "../keys/nav.svelte";
  import { Kbd, watch } from "@context/ui";
  import { copy } from "../lib/copy";
  import { hasIssuePromptContent, type IssuePromptDraft } from "../lib/drafts";
  import type { IssueAppId } from "../lib/issueApps";
  import { promptChipAttachments } from "../lib/issueAttachments";
  import {
    initialAppForMode,
    initialTextForMode,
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
    type PromptEditorHandle,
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
  import AttachmentCiteStrip from "./AttachmentCiteStrip.svelte";
  import IssuePromptEditor from "./IssuePromptEditor.svelte";
  import IssuePromptFooter from "./IssuePromptFooter.svelte";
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
  let editorHandle: PromptEditorHandle | undefined;
  let formEl: HTMLFormElement | undefined = $state();

  const isCommitMode = $derived(mode.kind === "new" || mode.kind === "edit");
  const currentIssueId = $derived(promptIssueId(mode));
  const chipAttachments = $derived(promptChipAttachments(currentIssueId, issuesStore.byId, pendingAttachments));
  const localPreviewMap = $derived(buildLocalPreviewMap(pendingAttachments));
  const dirty = $derived(hasIssuePromptContent({ text, image, attachments: pendingAttachments }));
  const heading = $derived(promptHeading(mode, blockedBySelected));
  const placeholder = $derived(promptPlaceholder(mode));
  const submitLabel = $derived(promptSubmitLabel(mode, later));
  const canSubmit = $derived(!saving && resolveIssueCommit(text, isCommitMode, app).title.length > 0);

  function resetDraftImages(): void {
    revokePreviewUrls(pendingAttachments);
    pendingAttachments = [];
    [image, activeShotKey, boxes] = [null, null, []];
  }

  const currentActiveShot = (): ActiveShotState | null =>
    image && activeShotKey ? { image, sha: activeShotKey.sha, ext: activeShotKey.ext, boxes, shotMode } : null;

  const citeAttachment = (att: {
    readonly sha: string;
    readonly ext: string;
    readonly caption?: string | undefined;
  }): void => editorHandle?.insertCitation(att);

  async function addPastedImage(img: PromptImage): Promise<void> {
    const res = await appendPastedShot(text, pendingAttachments, currentActiveShot(), img);
    pendingAttachments = [...res.pending];
    if (res.text !== text) {
      text = res.text;
      editorHandle?.setText(res.text);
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
      editorHandle?.clearPopups();
      editorHandle?.setText(nextText);
      if (autoFocus) editorHandle?.enter();
    },
  );

  $effect(() => {
    const attachments = toDraftAttachments(pendingAttachments);
    onDraftChange?.({ mode, text, app, later, createMore, blockedBySelected, image, attachments, boxes, shotMode });
  });
  $effect(() => {
    if (focusSeq > 0) editorHandle?.enter();
  });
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
    editorHandle?.clearPopups();
    editorHandle?.setText("");
    editorHandle?.enter();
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

  $effect(() => {
    const form = formEl;
    if (!form) return;
    form.addEventListener("keydown", handleFormKey);
    return () => form.removeEventListener("keydown", handleFormKey);
  });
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
    <IssuePromptEditor
      modeKey={mode.kind}
      commitMode={isCommitMode}
      {currentIssueId}
      {text}
      {placeholder}
      {autoFocus}
      {pendingAttachments}
      {localPreviewMap}
      onChange={(next: string) => (text = next)}
      onAppPicked={(next: IssueAppId) => (app = next)}
      onSubmit={(raw: string) => submitText(raw, false)}
      onAlternateSubmit={mode.kind === "new" ? (raw: string) => submitText(raw, true) : undefined}
      onPasteImage={async (file: File) => addPastedImage(await readImageFile(file))}
      onLeave={handleLeave}
      onReady={(handle: PromptEditorHandle) => {
        editorHandle = handle;
      }}
    />
    <AttachmentCiteStrip
      chips={chipAttachments}
      baseUrl={issuesStore.baseUrl}
      onCite={citeAttachment}
      onRemovePending={removePending}
    />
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
    <IssuePromptFooter
      {mode}
      {app}
      {createMore}
      {later}
      {blockedBySelected}
      {dirty}
      hasImage={image !== null}
      {canSubmit}
      {submitLabel}
      onAppChange={(next: IssueAppId | null) => (app = next)}
      onCreateMoreChange={(next: boolean) => (createMore = next)}
      onLaterChange={(next: boolean) => (later = next)}
      onBlockedChange={(next: boolean) => (blockedBySelected = next)}
      onCapture={onCapture ? () => void onCapture().then((shot) => shot && addPastedImage(shot)) : undefined}
      onCancel={cancel}
    />
  </div>
</form>
