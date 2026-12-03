/** Svelte action attaching lightweight desktop Vim editing to single-line canvas title inputs. */
import {
  createInlineVimState,
  type InlineVimState,
  selectionForInlineVim,
  stepInlineVim,
  syncInsertState,
  syncPointerSelection,
  vimSubModeForInlineState,
} from "./inline-vim.ts";
import type { VimSubMode } from "./live-preview.ts";
import { isCoarsePrimaryPointer } from "./selection-overlay.ts";

export interface InlineTitleEditorOptions {
  readonly initialValue: string;
  readonly vimMode: boolean;
  readonly onCommit: (value: string) => void;
  readonly onCancel: () => void;
  readonly onVimSubModeChange?: ((mode: VimSubMode | null) => void) | undefined;
}

function isDesktopVimEnabled(vimMode: boolean): boolean {
  return vimMode && !isCoarsePrimaryPointer();
}

function applyVimDomState(el: HTMLInputElement, state: InlineVimState, opts: InlineTitleEditorOptions): void {
  if (el.value !== state.text) el.value = state.text;
  const sel = selectionForInlineVim(state);
  el.setSelectionRange(sel.start, sel.end, sel.direction);
  const subMode = vimSubModeForInlineState(state);
  el.dataset.inlineVimMode = subMode;
  el.classList.toggle("caret-transparent", subMode !== "insert" && state.text.length > 0);
  opts.onVimSubModeChange?.(subMode);
}

function clearVimDomState(el: HTMLInputElement, opts: InlineTitleEditorOptions): void {
  delete el.dataset.inlineVimMode;
  el.classList.remove("caret-transparent");
  opts.onVimSubModeChange?.(null);
}

function handlePlainKeyDown(el: HTMLInputElement, e: KeyboardEvent, opts: InlineTitleEditorOptions): void {
  if (e.key === "Enter") {
    e.preventDefault();
    opts.onCommit(el.value);
  } else if (e.key === "Escape") {
    e.preventDefault();
    opts.onCancel();
  }
}

function handleVimKeyDown(
  el: HTMLInputElement,
  e: KeyboardEvent,
  vimState: InlineVimState,
  opts: InlineTitleEditorOptions,
): InlineVimState {
  const synced =
    vimState.mode === "insert" ? syncInsertState(vimState, el.value, el.selectionEnd ?? el.value.length) : vimState;
  const outcome = stepInlineVim(synced, e);
  if (outcome.kind === "pass") return synced;
  e.preventDefault();
  e.stopPropagation();
  if (outcome.kind === "commit") {
    opts.onCommit(outcome.text);
    return synced;
  }
  if (outcome.kind === "cancel") {
    opts.onCancel();
    return synced;
  }
  applyVimDomState(el, outcome.state, opts);
  return outcome.state;
}

/**
 * Mounts focus/select-all plus optional lightweight single-line Vim editing on desktop
 * whenever Canvas Vim mode is enabled (`!isCoarsePrimaryPointer()`).
 */
export function inlineTitleEditor(
  el: HTMLInputElement,
  initialOpts: InlineTitleEditorOptions,
): { update: (next: InlineTitleEditorOptions) => void; destroy: () => void } {
  let opts = initialOpts;
  let vimActive = isDesktopVimEnabled(opts.vimMode);
  let vimState: InlineVimState = createInlineVimState(opts.initialValue, "insert");

  el.value = opts.initialValue;
  if (vimActive) {
    el.dataset.inlineVimMode = "insert";
    opts.onVimSubModeChange?.("insert");
  }
  queueMicrotask(() => {
    el.focus();
    el.select();
  });

  const onKeyDown = (e: KeyboardEvent): void => {
    if (!vimActive) {
      handlePlainKeyDown(el, e, opts);
      return;
    }
    vimState = handleVimKeyDown(el, e, vimState, opts);
  };
  const onInput = (): void => {
    if (vimActive && vimState.mode === "insert") {
      vimState = syncInsertState(vimState, el.value, el.selectionEnd ?? el.value.length);
    }
  };
  const onMouseUp = (): void => {
    if (!vimActive || vimState.mode === "insert") return;
    vimState = syncPointerSelection(vimState, el.selectionStart ?? 0, el.selectionEnd ?? 0);
    applyVimDomState(el, vimState, opts);
  };

  el.addEventListener("keydown", onKeyDown);
  el.addEventListener("input", onInput);
  el.addEventListener("mouseup", onMouseUp);

  return {
    update(next: InlineTitleEditorOptions): void {
      opts = next;
      const nextActive = isDesktopVimEnabled(opts.vimMode);
      if (nextActive === vimActive) return;
      vimActive = nextActive;
      if (vimActive) {
        vimState = createInlineVimState(el.value, "insert");
        el.dataset.inlineVimMode = "insert";
        opts.onVimSubModeChange?.("insert");
      } else {
        clearVimDomState(el, opts);
      }
    },
    destroy(): void {
      el.removeEventListener("keydown", onKeyDown);
      el.removeEventListener("input", onInput);
      el.removeEventListener("mouseup", onMouseUp);
      clearVimDomState(el, opts);
    },
  };
}
