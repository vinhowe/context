<script lang="ts">
  import type { EditorView } from "@codemirror/view";
  import { renderAnnotatedShot, ShotPreview, type NormBox, type ShotMode } from "@context/dev-review";
  import { untrack } from "svelte";

  import { nav, type EditorControls } from "../keys/nav.svelte";
  import { Kbd } from "../lib/components/ui/kbd";
  import { hasIssuePromptContent, type IssuePromptDraft } from "../lib/drafts";
  import { filterAppCandidates, type ActiveAtQuery, type IssueAppId, type IssueAppSpec } from "../lib/issueApps";
  import {
    commitTitleExtension,
    createAtMentionExtension,
    initialAppForMode,
    initialTextForMode,
    mentionKeyAction,
    mentionPopupCoords,
    mentionReplacement,
    promptHeading,
    promptPlaceholder,
    promptSubmitLabel,
    resolveIssueCommit,
  } from "../lib/issueCommit";
  import {
    readClipboardImage,
    readImageFile,
    type IssuePromptMode,
    type IssuePromptSubmitPayload,
    type PromptImage,
  } from "../lib/issues-helpers";
  import AppMentionPicker from "./AppMentionPicker.svelte";
  import Editor from "./Editor.svelte";
  import IssuePromptFooter from "./IssuePromptFooter.svelte";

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
    onSubmit: (payload: IssuePromptSubmitPayload) => Promise<void> | void;
    onCancel: () => void;
  } = $props();

  const seeded = untrack(() => initialDraft);
  let text = $state(seeded?.text ?? untrack(() => initialTextForMode(mode)));
  let app = $state<IssueAppId | null>(seeded ? seeded.app : untrack(() => initialAppForMode(mode)));
  let later = $state(seeded?.later ?? untrack(() => (mode.kind === "new" ? mode.defaultLater : false)));
  let createMore = $state(seeded?.createMore ?? false);
  let blockedBySelected = $state(
    seeded?.blockedBySelected ??
      untrack(() => (mode.kind === "new" ? Boolean(mode.blocker && mode.defaultBlocked) : false)),
  );
  let image = $state<PromptImage | null>(seeded?.image ?? null);
  let boxes = $state<NormBox[]>(seeded ? [...seeded.boxes] : []);
  let shotMode = $state<ShotMode>(seeded?.shotMode ?? "highlight");
  let saving = $state(false);
  let lastMode = untrack(() => mode);

  let editor: EditorControls | undefined = $state();
  let editorView: EditorView | undefined;
  let formEl: HTMLFormElement | undefined = $state();
  let editorWrapEl: HTMLDivElement | undefined = $state();
  let mentionQuery = $state<ActiveAtQuery | null>(null);
  let dismissedAtFrom = $state<number | null>(null);
  let mentionIndex = $state(0);
  let mentionPos = $state({ left: 0, top: 28 });

  const isCommitMode = $derived(mode.kind === "new" || mode.kind === "edit");
  const visibleMention = $derived(
    isCommitMode && mentionQuery && mentionQuery.from !== dismissedAtFrom ? mentionQuery : null,
  );
  const mentionCandidates = $derived(visibleMention ? filterAppCandidates(visibleMention.query) : []);
  const dirty = $derived(hasIssuePromptContent({ text, image }));
  const heading = $derived(promptHeading(mode, blockedBySelected));
  const placeholder = $derived(promptPlaceholder(mode));
  const submitLabel = $derived(promptSubmitLabel(mode, later));
  const canSubmit = $derived(!saving && resolveIssueCommit(text, isCommitMode, app).title.length > 0);
  const commitExtensions = [commitTitleExtension, createAtMentionExtension(handleMentionQuery)];

  function setShot(next: PromptImage | null): void {
    image = next;
    boxes = [];
  }

  $effect(() => {
    if (mode === lastMode) return;
    lastMode = mode;
    text = initialTextForMode(mode);
    app = initialAppForMode(mode);
    later = mode.kind === "new" ? mode.defaultLater : false;
    blockedBySelected = mode.kind === "new" ? Boolean(mode.blocker && mode.defaultBlocked) : false;
    setShot(null);
    shotMode = "highlight";
    mentionQuery = dismissedAtFrom = null;
    editor?.setText(text);
    if (autoFocus) editor?.enter();
  });

  $effect(() => onDraftChange?.({ mode, text, app, later, createMore, blockedBySelected, image, boxes, shotMode }));
  $effect(() => {
    if (focusSeq > 0) editor?.enter();
  });

  function handleMentionQuery(next: ActiveAtQuery | null): void {
    if (!next) {
      mentionQuery = dismissedAtFrom = null;
      return;
    }
    if (dismissedAtFrom !== null && next.from !== dismissedAtFrom) dismissedAtFrom = null;
    if (next.query !== mentionQuery?.query || next.from !== mentionQuery.from) mentionIndex = 0;
    mentionQuery = next;
    const coords = mentionPopupCoords(editorView, editorWrapEl, next.from);
    if (coords) mentionPos = coords;
  }

  function pickMention(spec: IssueAppSpec): void {
    const active = visibleMention;
    app = spec.id;
    mentionQuery = dismissedAtFrom = null;
    if (!editorView || !active) return;
    const edit = mentionReplacement(editorView.state.doc.toString(), active, spec.mention);
    editorView.dispatch({
      changes: { from: edit.from, to: edit.to, insert: edit.insert },
      selection: { anchor: edit.anchor },
    });
    editorView.focus();
  }

  function handleMentionKey(event: KeyboardEvent): void {
    if (!visibleMention || mentionCandidates.length === 0) return;
    const action = mentionKeyAction(event);
    if (action === "pass") return;
    event.preventDefault();
    event.stopPropagation();
    const len = mentionCandidates.length;
    if (action === "next") mentionIndex = (mentionIndex + 1) % len;
    else if (action === "prev") mentionIndex = (mentionIndex - 1 + len) % len;
    else if (action === "dismiss") dismissedAtFrom = visibleMention.from;
    else {
      const picked = mentionCandidates[mentionIndex] ?? mentionCandidates[0];
      if (picked) pickMention(picked);
    }
  }

  $effect(() => {
    const wrap = editorWrapEl;
    if (!wrap) return;
    wrap.addEventListener("keydown", handleMentionKey, true);
    return () => wrap.removeEventListener("keydown", handleMentionKey, true);
  });

  async function handleFormPaste(event: ClipboardEvent): Promise<void> {
    if (event.target instanceof Element && event.target.closest(".cm-editor")) return;
    const pasted = await readClipboardImage(event);
    if (pasted) setShot(pasted);
  }

  function buildPayload(
    resolved: { readonly title: string; readonly body: string; readonly app: IssueAppId | null },
    baked: PromptImage | undefined,
    stayOpen: boolean,
  ): IssuePromptSubmitPayload {
    const blockedBy = mode.kind === "new" && blockedBySelected && mode.blocker ? [mode.blocker.id] : undefined;
    return {
      ...resolved,
      later,
      ...(blockedBy ? { blockedBy } : {}),
      ...(baked ? { image: baked } : {}),
      ...(stayOpen ? { keepOpen: true } : {}),
    };
  }

  async function submitText(raw: string, keepOpen: boolean): Promise<boolean> {
    const resolved = resolveIssueCommit(raw, isCommitMode, app);
    if (!resolved.title || saving) return false;
    const stayOpen = mode.kind === "new" && (keepOpen || createMore);
    saving = true;
    try {
      const baked = image ? await renderAnnotatedShot(image, boxes, shotMode) : undefined;
      if (!stayOpen) nav.leaveEditor();
      await onSubmit(buildPayload(resolved, baked, stayOpen));
      if (stayOpen) {
        text = "";
        setShot(null);
        mentionQuery = dismissedAtFrom = null;
        editor?.setText("");
        editor?.enter();
      }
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

  function onFormKey(event: KeyboardEvent): void {
    if (event.target instanceof Element && event.target.closest(".cm-editor")) return;
    if (event.key === "Escape") {
      event.preventDefault();
      handleLeave();
    } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void submitText(text, event.shiftKey);
    }
  }

  $effect(() => {
    const form = formEl;
    if (!form) return;
    form.addEventListener("keydown", onFormKey);
    return () => form.removeEventListener("keydown", onFormKey);
  });
</script>

<form
  bind:this={formEl}
  class="min-w-0 border-b bg-card px-3 py-2.5 text-xs sm:px-4 sm:py-3"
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
    <span class="flex flex-wrap items-center gap-1.5 text-[0.6875rem] text-muted-foreground">
      {#if isCommitMode}<Kbd>@</Kbd> app{/if}
      <Kbd>⌘V</Kbd> image <Kbd>⌘Enter</Kbd> submit
      {#if mode.kind === "new"}<Kbd>⌘⇧Enter</Kbd> + another{/if}
      <Kbd>Esc</Kbd>
      {dirty ? "leave" : "cancel"}
    </span>
  </div>
  <div class="flex flex-col gap-2">
    <div class="relative" bind:this={editorWrapEl}>
      {#key mode.kind}
        <Editor
          initial={text}
          {placeholder}
          markdown={true}
          extraExtensions={isCommitMode ? commitExtensions : undefined}
          onChange={(next: string) => (text = next)}
          onSubmit={(raw: string) => submitText(raw, false)}
          onAlternateSubmit={mode.kind === "new" ? (raw: string) => submitText(raw, true) : undefined}
          onPasteImage={async (file: File) => setShot(await readImageFile(file))}
          onLeave={handleLeave}
          onViewReady={(v: EditorView) => (editorView = v)}
          onready={(controls: EditorControls) => {
            editor = controls;
            if (autoFocus) controls.enter();
          }}
        />
      {/key}
      {#if visibleMention}
        <AppMentionPicker
          candidates={mentionCandidates}
          index={mentionIndex}
          position={mentionPos}
          onHover={(next: number) => (mentionIndex = next)}
          onSelect={pickMention}
        />
      {/if}
    </div>
    {#if image}
      <ShotPreview
        {image}
        {boxes}
        mode={shotMode}
        maxHeightPx={160}
        onBoxesChange={(next: NormBox[]) => (boxes = next)}
        onModeChange={(next: ShotMode) => (shotMode = next)}
        onRemove={() => setShot(null)}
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
      onCapture={onCapture ? () => void onCapture().then((shot) => shot && setShot(shot)) : undefined}
      onCancel={cancel}
    />
  </div>
</form>
