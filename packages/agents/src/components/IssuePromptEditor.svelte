<script lang="ts">
  import type { EditorView } from "@codemirror/view";
  import { cn } from "@context/ui";

  import type { EditorControls } from "../keys/nav.svelte";
  import {
    EditorPopupController,
    attachPopupKeydown,
    createIssueRefPopup,
    dispatchTextEdit,
  } from "../lib/editorPopup.svelte";
  import { filterAppCandidates, findActiveAtQuery, type IssueAppId, type IssueAppSpec } from "../lib/issueApps";
  import {
    buildAttachmentCandidates,
    citationInsertEdit,
    findActiveImageCiteQuery,
    formatAttachmentCitation,
    imageCiteReplacement,
    issueAssetUrl,
    type AttachmentCandidate,
    type PendingAttachmentRef,
    type TextEdit,
  } from "../lib/issueAttachments";
  import { commitTitleExtension, mentionReplacement } from "../lib/issueCommit";
  import type { PromptEditorHandle } from "../lib/issuePromptHelpers";
  import { issuesStore } from "../lib/issues.svelte";
  import AppIcon from "./AppIcon.svelte";
  import Editor from "./Editor.svelte";
  import EditorPopupList from "./EditorPopupList.svelte";
  import IssueRefPicker from "./IssueRefPicker.svelte";

  const {
    modeKey,
    commitMode,
    currentIssueId,
    text,
    placeholder,
    autoFocus = true,
    pendingAttachments,
    localPreviewMap,
    onChange,
    onAppPicked,
    onSubmit,
    onAlternateSubmit,
    onPasteImage,
    onLeave,
    onReady,
  }: {
    modeKey: string;
    commitMode: boolean;
    currentIssueId: string | null;
    text: string;
    placeholder: string;
    autoFocus?: boolean | undefined;
    pendingAttachments: readonly PendingAttachmentRef[];
    localPreviewMap: ReadonlyMap<string, string>;
    onChange: (next: string) => void;
    onAppPicked: (app: IssueAppId) => void;
    onSubmit: (raw: string) => Promise<boolean> | boolean;
    onAlternateSubmit?: ((raw: string) => Promise<boolean> | boolean) | undefined;
    onPasteImage: (file: File) => Promise<void> | void;
    onLeave: () => void;
    onReady?: ((handle: PromptEditorHandle) => void) | undefined;
  } = $props();

  let editor: EditorControls | undefined = $state();
  let editorView: EditorView | undefined;
  let wrapEl: HTMLDivElement | undefined = $state();

  function applyEdit(edit: TextEdit): void {
    if (editorView) dispatchTextEdit(editorView, edit, onChange);
    else onChange(`${text.slice(0, edit.from)}${edit.insert}${text.slice(edit.to)}`);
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
    isEnabled: () => commitMode,
    getCandidates: filterAppCandidates,
    onPick: (spec, active, doc) => {
      onAppPicked(spec.id);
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

  function sourceBadge(item: AttachmentCandidate): string {
    return item.source === "pending" ? "pasted" : item.source === "current" ? "this issue" : (item.issueId ?? "other");
  }

  function clearPopups(): void {
    mentionPopup.clear();
    citePopup.clear();
    issueRefs.popup.clear();
  }

  function insertCitation(att: {
    readonly sha: string;
    readonly ext: string;
    readonly caption?: string | undefined;
  }): void {
    const doc = editorView ? editorView.state.doc.toString() : text;
    const sel = editorView ? editorView.state.selection.main : { from: doc.length, to: doc.length };
    applyEdit(citationInsertEdit(doc, sel, formatAttachmentCitation(att), commitMode));
  }

  $effect(() => attachPopupKeydown(wrapEl, [citePopup, mentionPopup, issueRefs.popup]));
  $effect(() => issueRefs.syncLive());

  function handleEditorReady(controls: EditorControls): void {
    editor = controls;
    onReady?.({
      enter: () => editor?.enter(),
      setText: (next: string) => editor?.setText(next),
      insertCitation,
      clearPopups,
    });
    if (autoFocus) controls.enter();
  }
</script>

<div class="relative" bind:this={wrapEl}>
  {#key modeKey}
    <Editor
      initial={text}
      {placeholder}
      markdown={true}
      {resolveImageUrl}
      extraExtensions={commitMode ? commitExtensions : noteExtensions}
      {onChange}
      {onSubmit}
      {onAlternateSubmit}
      {onPasteImage}
      {onLeave}
      onViewReady={(v: EditorView) => (editorView = v)}
      onready={handleEditorReady}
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
          {sourceBadge(entry)}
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
