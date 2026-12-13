// Observes declarative shell overlay attributes and editable-input focus in the DOM so native
// child WebContentsViews yield z-order when an overlay opens and never steal focus while a shell
// text control (address bar, find bar, inline rename, etc.) owns keyboard input.
export const SHELL_OVERLAY_SELECTOR = [
  "[data-modal-dialog]",
  "[data-form-dialog]",
  '[data-key-scope="overlay"]',
  "[data-sidebar-backdrop]",
  "[data-dev-shield]",
  "[data-dev-overlay]:not([data-dev-pill]):not([data-dev-nonblocking])",
  "dialog[open]",
].join(", ");

const OBSERVED_ATTRIBUTES = [
  "data-modal-dialog",
  "data-form-dialog",
  "data-key-scope",
  "data-sidebar-backdrop",
  "data-dev-shield",
  "data-dev-overlay",
  "data-dev-pill",
  "data-dev-nonblocking",
  "open",
];

export interface ShellPresence {
  readonly overlayOpen: boolean;
  readonly inputFocused: boolean;
}

export function isEditableShellElement(el: EventTarget | null): boolean {
  if (!el || typeof el !== "object") return false;
  const node = el as { readonly tagName?: unknown; readonly isContentEditable?: unknown };
  if (node.isContentEditable === true) return true;
  const tag = typeof node.tagName === "string" ? node.tagName.toUpperCase() : "";
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

function hasShellOverlay(root: ParentNode = document): boolean {
  return root.querySelector(SHELL_OVERLAY_SELECTOR) !== null;
}

function nodeMayAffectOverlay(node: Node): boolean {
  if (node.nodeType !== 1) return false;
  const el = node as Element;
  if (typeof el.matches === "function" && el.matches(SHELL_OVERLAY_SELECTOR)) return true;
  if (typeof el.querySelector === "function" && el.querySelector(SHELL_OVERLAY_SELECTOR) !== null) return true;
  return false;
}

function mutationsMayAffectOverlay(records: readonly MutationRecord[]): boolean {
  for (const record of records) {
    if (record.type === "attributes") return true;
    for (const node of record.addedNodes) {
      if (nodeMayAffectOverlay(node)) return true;
    }
    for (const node of record.removedNodes) {
      if (nodeMayAffectOverlay(node)) return true;
    }
  }
  return false;
}

export function observeShellOverlays(
  onChange: (state: ShellPresence) => void,
  root: HTMLElement = document.body,
): () => void {
  const doc = root.ownerDocument;
  const win = doc.defaultView ?? window;
  let alive = true;
  let overlayOpen = hasShellOverlay(root);
  let inputFocused =
    (typeof doc.hasFocus === "function" ? doc.hasFocus() : true) && isEditableShellElement(doc.activeElement);
  const emit = (nextOverlay: boolean, nextInput: boolean): void => {
    if (!alive) return;
    if (nextOverlay === overlayOpen && nextInput === inputFocused) return;
    overlayOpen = nextOverlay;
    inputFocused = nextInput;
    onChange({ overlayOpen, inputFocused });
  };
  onChange({ overlayOpen, inputFocused });
  const observer = new MutationObserver((records) => {
    // Skip full-document overlay scans on routine text/editor/transcript DOM churn (e.g. typing
    // in CodeMirror or streaming messages in a split next to a browser pane).
    if (!mutationsMayAffectOverlay(records)) return;
    const nextInput =
      (typeof doc.hasFocus === "function" ? doc.hasFocus() : true) && isEditableShellElement(doc.activeElement);
    emit(hasShellOverlay(root), nextInput);
  });
  observer.observe(root, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: OBSERVED_ATTRIBUTES,
  });
  const syncFocus = (): void => {
    if (!alive) return;
    const nextInput =
      (typeof doc.hasFocus === "function" ? doc.hasFocus() : true) && isEditableShellElement(doc.activeElement);
    emit(overlayOpen, nextInput);
  };
  const onFocusIn = (e: FocusEvent): void => {
    emit(overlayOpen, isEditableShellElement(e.target) || isEditableShellElement(doc.activeElement));
  };
  const onFocusOut = (): void => {
    // Defer focus loss off the synchronous DOM-removal stack: Svelte 5 fires `focusout` during
    // `remove_effect_dom` inside a `BLOCK_EFFECT`, where synchronous `$state` writes in `onChange`
    // throw `state_unsafe_mutation` and abort the flush batch.
    queueMicrotask(syncFocus);
  };
  const onWindowBlur = (): void => {
    emit(overlayOpen, false);
  };
  doc.addEventListener("focusin", onFocusIn, true);
  doc.addEventListener("focusout", onFocusOut, true);
  win.addEventListener("blur", onWindowBlur);
  return () => {
    alive = false;
    observer.disconnect();
    doc.removeEventListener("focusin", onFocusIn, true);
    doc.removeEventListener("focusout", onFocusOut, true);
    win.removeEventListener("blur", onWindowBlur);
  };
}
