/**
 * Canonical z-index hierarchy for canvas viewport layers and floating chrome.
 *
 * Every viewport layer imports its z-index from here so stacking invariants
 * (remote peer presence above resting nodes and active Focus-Swap editors,
 * below floating chrome, context menus, and modals) cannot drift across files.
 */
export const CANVAS_Z = {
  sections: 4,
  connectorLabels: 5,
  cards: 5,
  widgets: 6,
  widgetOverlay: 7,
  selection: 8,
  cardEditor: 12,
  comments: 14,
  peerCursors: 16,
  chrome: 20,
  commentsDrawer: 22,
  commentPopover: 24,
  contextMenu: 30,
  modal: 50,
  toast: 60,
} as const;
