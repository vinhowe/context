<script lang="ts">
  import type { EditorView } from "@codemirror/view";
  import type { Issue } from "@context/issues/core";

  import type { EditorControls } from "../keys/nav.svelte";
  import { filterAppCandidates, type ActiveAtQuery, type IssueAppId, type IssueAppSpec } from "../lib/issueApps";
  import {
    buildAttachmentCandidates,
    citationInsertEdit,
    createImageCiteExtension,
    formatAttachmentCitation,
    imageCiteReplacement,
    issueAssetUrl,
    type ActiveImageCiteQuery,
    type AttachmentCandidate,
    type PendingAttachmentRef,
    type TextEdit,
  } from "../lib/issueAttachments";
  import {
    commitTitleExtension,
    createAtMentionExtension,
    mentionKeyAction,
    mentionPopupCoords,
    mentionReplacement,
    type MentionKeyAction,
  } from "../lib/issueCommit";
  import type { PromptEditorHandle } from "../lib/issuePromptHelpers";
  import { IssueRefController } from "../lib/issueRefController.svelte";
  import { issuesStore } from "../lib/issues.svelte";
  import AppMentionPicker from "./AppMentionPicker.svelte";
  import AttachmentCitePicker from "./AttachmentCitePicker.svelte";
  import Editor from "./Editor.svelte";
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

  let mentionQuery = $state<ActiveAtQuery | null>(null);
  let dismissedAtFrom = $state<number | null>(null);
  let mentionIndex = $state(0);
  let mentionPos = $state({ left: 0, top: 28 });

  let citeQuery = $state<ActiveImageCiteQuery | null>(null);
  let dismissedCiteFrom = $state<number | null>(null);
  let citeIndex = $state(0);
  let citePos = $state({ left: 0, top: 28 });

  const issueRefs = new IssueRefController({
    getView: () => editorView,
    getWrap: () => wrapEl,
    getCurrentIssueId: () => currentIssueId,
    applyEdit,
  });

  const visibleMention = $derived(
    commitMode && mentionQuery && mentionQuery.from !== dismissedAtFrom ? mentionQuery : null,
  );
  const mentionCandidates = $derived(visibleMention ? filterAppCandidates(visibleMention.query) : []);
  const visibleCite = $derived(citeQuery && citeQuery.from !== dismissedCiteFrom ? citeQuery : null);
  const citeCandidates = $derived(
    visibleCite
      ? buildAttachmentCandidates(currentIssueId, issuesStore.byId, pendingAttachments, visibleCite.query)
      : [],
  );

  const citeExt = createImageCiteExtension(handleCiteQuery);
  const commitExtensions = [
    commitTitleExtension,
    createAtMentionExtension(handleMentionQuery),
    citeExt,
    ...issueRefs.extensions,
  ];
  const noteExtensions = [citeExt, ...issueRefs.extensions];

  const resolveImageUrl = (address: string): string | undefined =>
    issueAssetUrl(address, issuesStore.baseUrl, localPreviewMap);

  function clearPopups(): void {
    mentionQuery = dismissedAtFrom = citeQuery = dismissedCiteFrom = null;
    issueRefs.clear();
  }

  function applyEdit(edit: TextEdit): void {
    if (editorView) {
      editorView.dispatch({
        changes: { from: edit.from, to: edit.to, insert: edit.insert },
        selection: { anchor: edit.anchor },
      });
      onChange(editorView.state.doc.toString());
      editorView.focus();
      return;
    }
    onChange(`${text.slice(0, edit.from)}${edit.insert}${text.slice(edit.to)}`);
  }

  function insertCitation(att: {
    readonly sha: string;
    readonly ext: string;
    readonly caption?: string | undefined;
  }): void {
    const citation = formatAttachmentCitation(att);
    const doc = editorView ? editorView.state.doc.toString() : text;
    const sel = editorView ? editorView.state.selection.main : { from: doc.length, to: doc.length };
    applyEdit(citationInsertEdit(doc, sel, citation, commitMode));
  }

  function handleMentionQuery(next: ActiveAtQuery | null): void {
    if (!next) {
      mentionQuery = dismissedAtFrom = null;
      return;
    }
    if (dismissedAtFrom !== null && next.from !== dismissedAtFrom) dismissedAtFrom = null;
    if (next.query !== mentionQuery?.query || next.from !== mentionQuery.from) mentionIndex = 0;
    mentionQuery = next;
    const coords = mentionPopupCoords(editorView, wrapEl, next.from);
    if (coords) mentionPos = coords;
  }

  function handleCiteQuery(next: ActiveImageCiteQuery | null): void {
    if (!next) {
      citeQuery = dismissedCiteFrom = null;
      return;
    }
    if (dismissedCiteFrom !== null && next.from !== dismissedCiteFrom) dismissedCiteFrom = null;
    if (next.query !== citeQuery?.query || next.from !== citeQuery.from) citeIndex = 0;
    citeQuery = next;
    const coords = mentionPopupCoords(editorView, wrapEl, next.from);
    if (coords) citePos = coords;
  }

  function pickMention(spec: IssueAppSpec): void {
    const active = visibleMention;
    onAppPicked(spec.id);
    mentionQuery = dismissedAtFrom = null;
    if (!editorView || !active) return;
    applyEdit(mentionReplacement(editorView.state.doc.toString(), active, spec.mention));
  }

  function pickCite(item: AttachmentCandidate): void {
    const active = visibleCite;
    citeQuery = dismissedCiteFrom = null;
    if (!active) return;
    applyEdit(imageCiteReplacement(active, formatAttachmentCitation(item)));
  }

  function applyCiteKey(action: MentionKeyAction): void {
    const len = citeCandidates.length;
    if (action === "next") citeIndex = (citeIndex + 1) % len;
    else if (action === "prev") citeIndex = (citeIndex - 1 + len) % len;
    else if (action === "dismiss" && visibleCite) dismissedCiteFrom = visibleCite.from;
    else if (action === "pick") {
      const picked = citeCandidates[citeIndex] ?? citeCandidates[0];
      if (picked) pickCite(picked);
    }
  }

  function applyMentionKey(action: MentionKeyAction): void {
    const len = mentionCandidates.length;
    if (action === "next") mentionIndex = (mentionIndex + 1) % len;
    else if (action === "prev") mentionIndex = (mentionIndex - 1 + len) % len;
    else if (action === "dismiss" && visibleMention) dismissedAtFrom = visibleMention.from;
    else if (action === "pick") {
      const picked = mentionCandidates[mentionIndex] ?? mentionCandidates[0];
      if (picked) pickMention(picked);
    }
  }

  function activePopupKind(): "cite" | "mention" | "ref" | null {
    if (visibleCite && citeCandidates.length > 0) return "cite";
    if (visibleMention && mentionCandidates.length > 0) return "mention";
    if (issueRefs.isOpen) return "ref";
    return null;
  }

  function handlePopupKey(event: KeyboardEvent): void {
    const kind = activePopupKind();
    if (!kind) return;
    const action = mentionKeyAction(event);
    if (action === "pass") return;
    event.preventDefault();
    event.stopPropagation();
    if (kind === "cite") applyCiteKey(action);
    else if (kind === "mention") applyMentionKey(action);
    else issueRefs.applyKey(action);
  }

  $effect(() => {
    const wrap = wrapEl;
    if (!wrap) return;
    wrap.addEventListener("keydown", handlePopupKey, true);
    return () => wrap.removeEventListener("keydown", handlePopupKey, true);
  });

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
  {#if visibleCite}
    <AttachmentCitePicker
      candidates={citeCandidates}
      index={citeIndex}
      position={citePos}
      baseUrl={issuesStore.baseUrl}
      onHover={(next: number) => (citeIndex = next)}
      onSelect={pickCite}
    />
  {:else if visibleMention}
    <AppMentionPicker
      candidates={mentionCandidates}
      index={mentionIndex}
      position={mentionPos}
      onHover={(next: number) => (mentionIndex = next)}
      onSelect={pickMention}
    />
  {:else if issueRefs.active}
    <IssueRefPicker
      candidates={issueRefs.candidates}
      index={issueRefs.index}
      position={issueRefs.position}
      onHover={(next: number) => (issueRefs.index = next)}
      onSelect={(issue: Issue) => issueRefs.pick(issue)}
    />
  {/if}
</div>
