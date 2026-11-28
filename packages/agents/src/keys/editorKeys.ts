/**
 * Pure key decision for the CodeMirror vim editor (`Editor.svelte`).
 *
 * Multiline editors (the composer) send on Cmd+Enter / Ctrl+Enter and insert a newline on Enter
 * or Shift+Enter in insert mode. Single-line editors keep Enter to submit.
 */

export interface EditorKeyInput {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly repeat: boolean;
  readonly isComposing: boolean;
  readonly keyCode?: number | undefined;
}

export interface EditorKeyState {
  readonly singleLine: boolean;
  readonly insertMode: boolean;
  readonly idleNormal: boolean;
  readonly hasAlternate: boolean;
  readonly editorComposing?: boolean | undefined;
}

export type EditorKeyAction = "pass" | "consume" | "leave" | "newline" | "submit" | "submitAlternate";

function isComposing(input: EditorKeyInput, state: EditorKeyState): boolean {
  return input.isComposing || input.keyCode === 229 || state.editorComposing === true;
}

function isPlainEscape(input: EditorKeyInput): boolean {
  if (input.altKey || input.metaKey) return false;
  if (input.key === "Escape" && !input.ctrlKey && !input.shiftKey) return true;
  return input.ctrlKey && input.key === "[";
}

function submitAction(input: EditorKeyInput, state: EditorKeyState): EditorKeyAction {
  if (!state.insertMode && !state.idleNormal) return "pass";
  if (input.repeat) return "consume";
  return input.shiftKey && state.hasAlternate ? "submitAlternate" : "submit";
}

function singleLineEnterAction(input: EditorKeyInput, state: EditorKeyState): EditorKeyAction {
  const canSubmit = input.shiftKey ? state.insertMode : state.insertMode || state.idleNormal;
  if (!canSubmit) return "pass";
  return input.repeat ? "consume" : "submit";
}

function enterAction(input: EditorKeyInput, state: EditorKeyState): EditorKeyAction {
  if (input.altKey) return "pass";
  if (input.metaKey || input.ctrlKey) return submitAction(input, state);
  if (state.singleLine) return singleLineEnterAction(input, state);
  return state.insertMode ? "newline" : "pass";
}

export function editorKeyAction(input: EditorKeyInput, state: EditorKeyState): EditorKeyAction {
  if (isComposing(input, state)) return "pass";
  if (input.key === "Tab" && !input.ctrlKey && !input.metaKey && !input.altKey) return "consume";
  if (isPlainEscape(input)) return state.idleNormal ? "leave" : "pass";
  if (input.key === "Enter") return enterAction(input, state);
  return "pass";
}
