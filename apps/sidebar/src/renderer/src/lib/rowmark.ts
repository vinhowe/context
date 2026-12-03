// How an outline row is marked active/selected in its pane: while a new inline row (o / O) is
// being written in that pane, the new row holds the highlight instead of the line it opened from
// (leaving it empty puts the highlight straight back on that line).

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

const VISUAL_RADIUS = [
  "rounded-control",
  "rounded-t-control rounded-b-none",
  "rounded-t-none rounded-b-control",
  "rounded-none",
] as const;

/** Squircle corner classes for a row: Tier 0 `rounded-control` (6px), fused on contiguous VISUAL rows. */
export function rowRadiusClass(
  rows: readonly { key: string }[],
  index: number,
  range: ReadonlySet<string> | undefined,
): string {
  if (!range) return "rounded-control";
  const inRange = (i: number): boolean => {
    const row = rows[i];
    return row !== undefined && range.has(row.key);
  };
  if (!inRange(index)) return "rounded-control";
  const mask = (inRange(index - 1) ? 2 : 0) + (inRange(index + 1) ? 1 : 0);
  return VISUAL_RADIUS[mask] ?? "rounded-control";
}
