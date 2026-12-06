/**
 * Canonical keyboard-ownership classifier (`data-key-scope`) shared across Agents, Sidebar, and
 * embedded surfaces:
 * - No `data-key-scope` ancestor -> `"app"` (host handles plain vim/nav keys).
 * - `data-key-scope="shell"` -> `"shell"` (embedded surface owns its keys; shell chords still route).
 * - `data-key-scope="exclusive"` -> `"foreign"` (embedded surface owns all keys, including `g`-chords).
 * - `data-key-scope="overlay"` -> host shell overlay (Help / Picker) that pauses embedded surfaces.
 */

export type KeyOwner = "app" | "shell" | "foreign";

/** Minimal element shape needed for target classification (testable without DOM globals). */
export interface TargetLike {
  closest(selector: string): { getAttribute(name: string): string | null } | null;
}

const EDITOR_SELECTOR = ".cm-editor";
const EDITING_TARGET_SELECTOR = `${EDITOR_SELECTOR}, input, textarea, select, [contenteditable="true"], [contenteditable=""], [role="textbox"]`;
const KEY_SCOPE_SELECTOR = "[data-key-scope]";
/** Targets where keys belong exclusively to a control, editor, dialog, overlay, or interactive widget. */
const FOREIGN_TARGET_SELECTOR = `${EDITING_TARGET_SELECTOR}, [data-dev-overlay]:not([data-dev-pill]), [data-form-dialog], [data-modal-dialog], dialog[open], [data-widget-id], [role="application"]`;
const BLOCKING_MODAL_SELECTOR = "[data-dev-shield], [data-modal-dialog], dialog[open]";
const FORM_BLOCKING_MODAL_SELECTOR = `${BLOCKING_MODAL_SELECTOR}, [data-form-dialog]`;

/** Classify who owns a keyboard target: full app, embedded surface sharing shell chords, or foreign/exclusive control. */
export function classifyKeyTarget(target: TargetLike | null): KeyOwner {
  if (target === null) return "app";
  if (target.closest(FOREIGN_TARGET_SELECTOR) !== null) return "foreign";
  const scope = target.closest(KEY_SCOPE_SELECTOR);
  if (scope === null) return "app";
  const value = scope.getAttribute("data-key-scope");
  if (value === "exclusive" || value === "foreign") return "foreign";
  if (value === "shell") return "shell";
  return "app";
}

/** True when an event target sits inside a text input, select, contenteditable, or CodeMirror editor. */
export function isEditingTarget(target: EventTarget | null): boolean {
  return (
    typeof Element !== "undefined" && target instanceof Element && target.closest(EDITING_TARGET_SELECTOR) !== null
  );
}

/** True when an event target sits inside a CodeMirror editor (`.cm-editor`). */
export function isEditorTarget(target: EventTarget | null): boolean {
  return typeof Element !== "undefined" && target instanceof Element && target.closest(EDITOR_SELECTOR) !== null;
}

/** True when an event target belongs to an editor, input, dialog, dev-overlay, or widget control. */
export function isForeignTarget(target: EventTarget | null): boolean {
  return (
    typeof Element !== "undefined" && target instanceof Element && target.closest(FOREIGN_TARGET_SELECTOR) !== null
  );
}

/** True when a blocking modal, dev-review shield, or (optionally) form dialog is currently mounted. */
export function hasBlockingModal(
  doc: Pick<Document, "querySelector"> | null = typeof document !== "undefined" ? document : null,
  options?: { readonly includeFormDialogs?: boolean | undefined },
): boolean {
  if (!doc) return false;
  const selector = options?.includeFormDialogs ? FORM_BLOCKING_MODAL_SELECTOR : BLOCKING_MODAL_SELECTOR;
  return doc.querySelector(selector) !== null;
}

/** True when an element resides inside an embedded surface key scope (`shell` or `exclusive`). */
export function isInsideEmbeddedKeyScope(el: Element | null): boolean {
  const scope = el?.closest(KEY_SCOPE_SELECTOR);
  const value = scope?.getAttribute("data-key-scope");
  return value === "shell" || value === "exclusive";
}

/** Locate the active embedded surface root inside the Agents host container. */
export function findActiveEmbeddedKeyScope(root: ParentNode): HTMLElement | null {
  return root.querySelector<HTMLElement>(
    '[data-embedded-host="active"] [data-key-scope="shell"], [data-embedded-host="active"] [data-key-scope="exclusive"]',
  );
}
