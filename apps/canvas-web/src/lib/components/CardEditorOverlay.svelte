<script lang="ts">
  import { EditorState } from "@codemirror/state";
  import { EditorView, type ViewUpdate } from "@codemirror/view";
  import { onDestroy } from "svelte";
  import { CANVAS_Z } from "#lib/canvas-layers";
  import { createLivePreviewExtensions, readVimSubMode, reconfigureVimMode, type VimSubMode } from "#lib/live-preview";
  import type { LayoutMathFn } from "#lib/live-preview-math";
  import type { EditSessionView, TextSpliceInput } from "#lib/wasm/bridge";

  interface Props {
    session: EditSessionView;
    layoutMath: LayoutMathFn;
    vimMode: boolean;
    onSplice: (splice: TextSpliceInput) => void;
    onClose: () => void;
  }

  const { session, layoutMath, vimMode, onSplice, onClose }: Props = $props();

  let hostEl: HTMLDivElement | undefined = $state();
  let vimSubMode = $state<VimSubMode>("normal");
  let view: EditorView | null = null;
  let mountedKey = "";
  let lastSyncedText = "";
  let lastVimMode = false;
  let applyingRemote = false;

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
          if (vimMode) vimSubMode = readVimSubMode(update.view);
        }),
      ],
    });
    view = new EditorView({ state, parent: host });
    if (vimMode) vimSubMode = readVimSubMode(view);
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
      vimSubMode = vimMode ? readVimSubMode(view) : "normal";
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

  function computeDimDecls(isAutoWidth: boolean, isFixed: boolean, width: number, height: number): string {
    const wDecl = isAutoWidth ? `width:max-content;min-width:${width}px;` : `width:${width}px;`;
    const hDecl = isFixed ? `height:${height}px;max-height:${height}px;` : `min-height:${height}px;`;
    return `${wDecl}${hDecl}`;
  }

  function computeOverlayBoxStyle(edit: EditSessionView, loose: boolean): string {
    const z = edit.zoom;
    const radius = loose ? 4 * z : 12 * z;
    const isAutoWidth = edit.style.sizing === "auto_width";
    const isFixed = edit.style.sizing === "fixed";
    const nonLooseMinW = isFixed ? edit.screen_width : 120 * z;
    const minW = loose ? Math.max(16, edit.style.base_font_size) * z : nonLooseMinW;
    const minH = loose || isFixed ? edit.screen_height : 120 * z;
    const width = Math.max(edit.screen_width, minW);
    const height = Math.max(edit.screen_height, minH);
    if (edit.use_upright_lens) {
      const dims = computeDimDecls(isAutoWidth, isFixed, Math.max(width, 280), Math.max(height, 44));
      return `left:${edit.screen_x + edit.screen_width * 0.5}px;top:${edit.screen_y + edit.screen_height * 0.5}px;${dims}border-radius:${radius}px;transform:translate(-50%,-50%);`;
    }
    const rotDecl = Math.abs(edit.rotation_rad) > 1e-4 ? `transform:rotate(${edit.rotation_rad}rad);` : "";
    return `left:${edit.screen_x}px;top:${edit.screen_y}px;${computeDimDecls(isAutoWidth, isFixed, width, height)}border-radius:${radius}px;${rotDecl}`;
  }

  const boxStyle = $derived(computeOverlayBoxStyle(session, isLoose));
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  bind:this={hostEl}
  data-card-editor={session.node_id}
  data-card-chrome={session.style.chrome}
  class="fixed {isLoose
    ? 'ring-1 ring-inset ring-foreground/30 bg-transparent'
    : 'outline-1 -outline-offset-1 outline-foreground/35 bg-surface shadow-lg ring-2 ring-foreground/10'}"
  style={boxStyle}
  style:z-index={CANVAS_Z.cardEditor}
  onmousedown={handleHostMouseDown}
  onfocusout={handleFocusOut}
>
  {#if vimMode}
    <span
      data-vim-mode={vimSubMode}
      class="pointer-events-none absolute bottom-full left-0 mb-1.5 whitespace-nowrap rounded border border-border/60 bg-muted px-1.5 py-0.5 font-mono text-[10px] leading-none font-medium uppercase tracking-wider text-muted-foreground shadow-xs select-none"
    >
      {vimSubMode.replace("-", " ")}
    </span>
  {/if}
</div>
