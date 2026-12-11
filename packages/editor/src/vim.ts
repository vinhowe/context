import { EditorSelection, type Extension } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { Vim, vim, type CodeMirrorV, type MotionArgs, type Pos, type vimState } from "@replit/codemirror-vim";
import { vimCharRarity, type VimCharRarityOptions } from "./vimCharRarity.ts";

export interface VimExtensionOptions {
  /** Show the CodeMirror Vim status bar (defaults to `@replit/codemirror-vim`'s default). */
  readonly status?: boolean | undefined;
  /**
   * Highlight directional character rarity on pending `f`/`F`/`t`/`T` motions (default `true`).
   * Pass `false` to disable or an options object to customize triggers.
   */
  readonly charRarity?: boolean | VimCharRarityOptions | undefined;
}

type VerticalMotionFn = (
  cm: CodeMirrorV,
  head: Pos,
  motionArgs: MotionArgs,
  state: vimState,
) => Pos | [Pos, Pos] | null | undefined;

interface BuiltinMotions {
  moveByLines: VerticalMotionFn;
  moveByDisplayLines: VerticalMotionFn;
}

const WRAPPED_OR_LOGICAL_MOTION = "moveByWrappedOrLogicalLines";
const WRAPPED_LINE_MODES = ["normal", "visual"] as const;

let wrappedLineMotionsInstalled = false;

function isBuiltinMotions(value: unknown): value is BuiltinMotions {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof Reflect.get(value, "moveByLines") === "function" &&
    typeof Reflect.get(value, "moveByDisplayLines") === "function"
  );
}

function moveByWrappedOrLogicalLines(
  this: unknown,
  cm: CodeMirrorV,
  head: Pos,
  motionArgs: MotionArgs,
): Pos | [Pos, Pos] | null | undefined {
  if (!isBuiltinMotions(this)) return head;
  const state = cm.state.vim;
  const counted = motionArgs.repeatIsExplicit === true;
  const target = counted ? this.moveByLines : this.moveByDisplayLines;
  // Preserve vertical goal column (lastHPos / lastHSPos) across consecutive j/k presses,
  // since @replit/codemirror-vim checks vim.lastMotion against its built-in motion references.
  if (state.lastMotion === moveByWrappedOrLogicalLines) {
    state.lastMotion = target;
  }
  const delegatedArgs: MotionArgs = counted
    ? { ...motionArgs, linewise: true }
    : { ...motionArgs, repeat: 1, linewise: false };
  return target.call(this, cm, head, delegatedArgs, state);
}

/**
 * Idempotently configures global `@replit/codemirror-vim` keybindings so `j`/`k` (and `<Down>`/`<Up>`)
 * step by wrapped display lines when uncounted in normal and visual modes (`v:count == 0 ? 'gj' : 'j'`),
 * while preserving logical linewise motion for counted jumps (`3j`/`3k`) and operator-pending motions
 * (`dj`/`dk`, `yj`/`yk`, `cj`/`ck`).
 */
function installWrappedLineMotions(): void {
  if (wrappedLineMotionsInstalled) return;
  wrappedLineMotionsInstalled = true;
  Vim.defineMotion(WRAPPED_OR_LOGICAL_MOTION, moveByWrappedOrLogicalLines);
  for (const context of WRAPPED_LINE_MODES) {
    for (const key of ["j", "<Down>"]) {
      Vim.mapCommand(key, "motion", WRAPPED_OR_LOGICAL_MOTION, { forward: true, explicitRepeat: true }, { context });
    }
    for (const key of ["k", "<Up>"]) {
      Vim.mapCommand(key, "motion", WRAPPED_OR_LOGICAL_MOTION, { forward: false, explicitRepeat: true }, { context });
    }
  }
}

/**
 * Shared CodeMirror 6 Vim extension configured with count-aware wrapped-line vertical motions
 * and instant directional character-rarity highlights for `f`/`F`/`t`/`T`.
 */
export function createVimExtension(options?: VimExtensionOptions): Extension {
  installWrappedLineMotions();
  const base = options?.status === undefined ? vim() : vim({ status: options.status });
  const rarity = options?.charRarity;
  if (rarity === false) return base;
  return [base, vimCharRarity(typeof rarity === "object" ? rarity : undefined)];
}

/**
 * Whether the main cursor sits on the outermost display (wrapped) line in `dir`
 * (`-1` = first visual row of the document, `1` = last visual row of the document).
 * Falls back to logical line boundaries when layout coordinates are unavailable.
 */
export function isAtVisualBoundary(view: EditorView, dir: 1 | -1): boolean {
  const { doc, selection } = view.state;
  const head = selection.main.head;
  const line = doc.lineAt(head);
  if (dir < 0) {
    if (line.number > 1) return false;
    if (head <= line.from) return true;
    const assoc = head === line.to ? -1 : 1;
    return view.moveToLineBoundary(EditorSelection.cursor(head, assoc), false, true).head <= line.from;
  }
  if (line.number < doc.lines) return false;
  if (head >= line.to) return true;
  return view.moveToLineBoundary(EditorSelection.cursor(head, 1), true, true).head >= line.to;
}
