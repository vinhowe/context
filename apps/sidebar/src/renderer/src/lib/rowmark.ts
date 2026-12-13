// How an outline row is marked active/selected in its pane: while a new inline row (o / O) is
// being written in that pane, the new row holds the highlight instead of the line it opened from
// (leaving it empty puts the highlight straight back on that line).

import { connectedSelectionRadius } from "./tree-selection";

export interface PaneSelection {
  selKey: string | undefined;
  writingNew: boolean;
  range?: ReadonlySet<string>;
}

/** Whether an existing outline line is highlighted in its pane. */
export function isLineSelected(key: string, state: PaneSelection): boolean {
  if (state.writingNew) return false;
  return key === state.selKey || state.range?.has(key) === true;
}

/** A row's bullet mark: focused when active with keyboard, dimmed when unfocused, none at rest. */
export function bulletMark(selected: boolean, focused: boolean): "focused" | "selected" | undefined {
  if (!selected) return undefined;
  return focused ? "focused" : "selected";
}

/** Squircle corner classes for a row: Tier 0 `rounded-control` (6px), fused on contiguous VISUAL rows. */
export function rowRadiusClass(
  rows: readonly { key: string }[],
  index: number,
  range: ReadonlySet<string> | undefined,
): string {
  return connectedSelectionRadius(rows, index, range, (row) => row.key);
}
