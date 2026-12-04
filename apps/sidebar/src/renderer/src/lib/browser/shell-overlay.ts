// Observes declarative shell overlay attributes in the DOM so native child WebContentsViews
// automatically yield z-order whenever any modal, drawer, popover, or dev-review surface is open.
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

function hasShellOverlay(root: ParentNode = document): boolean {
  return root.querySelector(SHELL_OVERLAY_SELECTOR) !== null;
}

export function observeShellOverlays(onChange: (open: boolean) => void, root: HTMLElement = document.body): () => void {
  let open = hasShellOverlay(root);
  onChange(open);
  const observer = new MutationObserver(() => {
    const next = hasShellOverlay(root);
    if (next === open) return;
    open = next;
    onChange(open);
  });
  observer.observe(root, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: OBSERVED_ATTRIBUTES,
  });
  return () => observer.disconnect();
}
