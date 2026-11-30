<script lang="ts">
  import { EditorState } from "@codemirror/state";
  import { EditorView, type ViewUpdate } from "@codemirror/view";
  import { onDestroy } from "svelte";
  import { CANVAS_Z } from "#lib/canvas-layers";
  import {
    createLivePreviewExtensions,
    readVimSubMode,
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
  let lastSyncedText = "";
  let lastVimMode = false;
  let applyingRemote = false;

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
    view.focus();
  }

  $effect(() => {
    const host = hostEl;
    if (!host) return;
    const s = session.style;
    const key = `${session.node_id}:${Math.round(session.zoom * 100)}:${s.chrome}:${s.sizing}:${s.font}:${s.align}:${Math.round(s.base_font_size)}`;
    if (key !== mountedKey) {
      mountedKey = key;
      mountEditor(host, session);
      return;
    }
    if (view && vimMode !== lastVimMode) {
      lastVimMode = vimMode;
      reconfigureVimMode(view, vimMode);
      syncVimListener(view, vimMode);
    }
    if (view && !view.composing && session.text !== lastSyncedText) {
      const diff = diffRange(lastSyncedText, session.text);
      if (diff) {
        applyingRemote = true;
        lastSyncedText = session.text;
        const caret = Math.min(session.caret_utf16, session.text.length);
        view.dispatch({
          changes: { from: diff.from, to: diff.to, insert: diff.insert },
          selection: { anchor: caret },
        });
        applyingRemote = false;
      }
    }
  });

  onDestroy(() => {
    unsubscribeVim?.();
    unsubscribeVim = null;
    onVimSubModeChange?.(null);
    view?.destroy();
    view = null;
  });

  function handleFocusOut(e: FocusEvent): void {
    const next = e.relatedTarget;
    if (next instanceof Node && hostEl?.contains(next)) return;
    onClose();
  }

  function handleHostMouseDown(e: MouseEvent): void {
    if (e.target === hostEl) {
      e.preventDefault();
      view?.focus();
    }
  }

  const isLoose = $derived(session.style.chrome === "loose");

  const boxStyle = $derived.by(() => {
    const z = session.zoom;
    const radius = isLoose ? 4 * z : 12 * z;
    const isAutoWidth = session.style.sizing === "auto_width";
    const minW = isLoose ? Math.max(16, session.style.base_font_size) * z : 220 * z;
    const minH = isLoose ? session.screen_height : 120 * z;
    const width = Math.max(session.screen_width, minW);
    const height = Math.max(session.screen_height, minH);
    const widthDecl = isAutoWidth ? `width:max-content;min-width:${width}px;` : `width:${width}px;`;
    if (session.use_upright_lens) {
      const lensW = Math.max(width, 280);
      const lensWidthDecl = isAutoWidth ? `width:max-content;min-width:${lensW}px;` : `width:${lensW}px;`;
      return `left:${session.screen_x + session.screen_width * 0.5}px;top:${session.screen_y + session.screen_height * 0.5}px;${lensWidthDecl}min-height:${Math.max(height, 44)}px;border-radius:${radius}px;transform:translate(-50%,-50%);`;
    }
    return `left:${session.screen_x}px;top:${session.screen_y}px;${widthDecl}min-height:${height}px;border-radius:${radius}px;`;
  });
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  bind:this={hostEl}
  data-card-editor={session.node_id}
  data-card-chrome={session.style.chrome}
  class="fixed {isLoose
    ? 'border border-foreground/30 bg-transparent'
    : 'border border-foreground/35 bg-surface shadow-lg ring-2 ring-foreground/10'}"
  style={boxStyle}
  style:z-index={CANVAS_Z.cardEditor}
  onmousedown={handleHostMouseDown}
  onfocusout={handleFocusOut}
></div>
