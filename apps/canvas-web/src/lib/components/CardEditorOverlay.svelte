<script lang="ts">
  import { EditorState } from "@codemirror/state";
  import { EditorView, type ViewUpdate } from "@codemirror/view";
  import { onDestroy } from "svelte";
  import { CANVAS_Z } from "#lib/canvas-layers";
  import { isActiveFocusInEditorCompanion, isFocusWithinEditorScope } from "#lib/canvas-viewport-bounds";
  import { editorBoxStyle, editorMountKey, editorPresentationKey } from "#lib/card-editor-geometry";
  import {
    createLivePreviewExtensions,
    readVimSubMode,
    reconfigureLivePreviewPresentation,
    reconfigureVimMode,
    subscribeVimSubMode,
    type VimSubMode,
  } from "#lib/live-preview";
  import type { LayoutMathFn } from "#lib/live-preview-math";
  import type { EditSessionView, TextSpliceInput } from "#lib/wasm/bridge";

  interface Props {
    session: EditSessionView;
    layoutMath: LayoutMathFn;
    vimMode: boolean;
    onVimSubModeChange?: ((mode: VimSubMode | null) => void) | undefined;
    onSplice: (splice: TextSpliceInput) => void;
    onClose: () => void;
  }

  const { session, layoutMath, vimMode, onVimSubModeChange, onSplice, onClose }: Props = $props();

  let hostEl: HTMLDivElement | undefined = $state();
  let view: EditorView | null = null;
  let unsubscribeVim: (() => void) | null = null;
  let mountedKey = "";
  let lastPresentationKey = "";
  let lastSyncedText = "";
  let lastVimMode = false;
  let applyingRemote = false;
  let remounting = false;

  function syncVimListener(editor: EditorView, enabled: boolean): void {
    unsubscribeVim?.();
    unsubscribeVim = null;
    if (!enabled) {
      onVimSubModeChange?.(null);
      return;
    }
    unsubscribeVim = subscribeVimSubMode(editor, (mode) => onVimSubModeChange?.(mode));
    onVimSubModeChange?.(readVimSubMode(editor));
  }

  function diffRange(prev: string, next: string): { from: number; to: number; insert: string } | null {
    if (prev === next) return null;
    let start = 0;
    const minLen = Math.min(prev.length, next.length);
    while (start < minLen && prev.charCodeAt(start) === next.charCodeAt(start)) start += 1;
    let prevEnd = prev.length;
    let nextEnd = next.length;
    while (prevEnd > start && nextEnd > start && prev.charCodeAt(prevEnd - 1) === next.charCodeAt(nextEnd - 1)) {
      prevEnd -= 1;
      nextEnd -= 1;
    }
    return { from: start, to: prevEnd, insert: next.slice(start, nextEnd) };
  }

  function forwardChangesToLoro(update: ViewUpdate, nodeId: string): void {
    if (!update.docChanged || applyingRemote) return;
    const nextText = update.state.doc.toString();
    const diff = diffRange(lastSyncedText, nextText);
    if (!diff) return;
    lastSyncedText = nextText;
    onSplice({
      nodeId,
      start: diff.from,
      delLen: diff.to - diff.from,
      insert: diff.insert,
      nextCaret: update.state.selection.main.head,
    });
  }

  function mountEditor(host: HTMLDivElement, current: EditSessionView): void {
    remounting = true;
    try {
      unsubscribeVim?.();
      unsubscribeVim = null;
      view?.destroy();
      lastSyncedText = current.text;
      lastVimMode = vimMode;
      const caret = Math.min(current.caret_utf16, current.text.length);
      const nodeId = current.node_id;
      const state = EditorState.create({
        doc: current.text,
        selection: { anchor: caret },
        extensions: [
          ...createLivePreviewExtensions({ layoutMath, zoom: current.zoom, style: current.style, vimMode, onClose }),
          EditorView.updateListener.of((update) => {
            forwardChangesToLoro(update, nodeId);
            if (vimMode) onVimSubModeChange?.(readVimSubMode(update.view));
          }),
        ],
      });
      view = new EditorView({ state, parent: host });
      syncVimListener(view, vimMode);
      if (!isActiveFocusInEditorCompanion()) view.focus();
    } finally {
      remounting = false;
    }
  }

  function syncRemoteText(editor: EditorView, current: EditSessionView): void {
    if (editor.composing || current.text === lastSyncedText) return;
    const diff = diffRange(lastSyncedText, current.text);
    if (!diff) return;
    applyingRemote = true;
    lastSyncedText = current.text;
    const caret = Math.min(current.caret_utf16, current.text.length);
    editor.dispatch({
      changes: { from: diff.from, to: diff.to, insert: diff.insert },
      selection: { anchor: caret },
    });
    applyingRemote = false;
  }

  $effect(() => {
    const host = hostEl;
    if (!host) return;
    const key = editorMountKey(session);
    const presKey = editorPresentationKey(session);
    if (key !== mountedKey) {
      mountedKey = key;
      lastPresentationKey = presKey;
      mountEditor(host, session);
      return;
    }
    if (!view) return;
    if (presKey !== lastPresentationKey) {
      lastPresentationKey = presKey;
      reconfigureLivePreviewPresentation(view, { layoutMath, zoom: session.zoom, style: session.style });
    }
    if (vimMode !== lastVimMode) {
      lastVimMode = vimMode;
      reconfigureVimMode(view, vimMode);
      syncVimListener(view, vimMode);
    }
    syncRemoteText(view, session);
  });

  onDestroy(() => {
    unsubscribeVim?.();
    unsubscribeVim = null;
    onVimSubModeChange?.(null);
    view?.destroy();
    view = null;
  });

  function handleFocusOut(e: FocusEvent): void {
    if (remounting || isFocusWithinEditorScope(hostEl, e.relatedTarget)) return;
    onClose();
  }

  function handleHostMouseDown(e: MouseEvent): void {
    if (e.target === hostEl) {
      e.preventDefault();
      view?.focus();
    }
  }

  const isLoose = $derived(session.style.chrome === "loose");
  const boxStyle = $derived(editorBoxStyle(session));
</script>

<!-- svelte-ignore a11y_no_static_element_interactions (clicking host padding forwards focus into the mounted CodeMirror editor) -->
<div
  bind:this={hostEl}
  data-card-editor={session.node_id}
  data-card-chrome={session.style.chrome}
  class="absolute top-0 left-0 {isLoose
    ? 'ring-1 ring-inset ring-foreground/30 bg-transparent'
    : 'outline-1 -outline-offset-1 outline-foreground/35 bg-surface shadow-lg ring-2 ring-foreground/10'}"
  style={boxStyle}
  style:z-index={CANVAS_Z.cardEditor}
  onmousedown={handleHostMouseDown}
  onfocusout={handleFocusOut}
></div>
