/**
 * The picker: a fuzzy-filter list that takes the keyboard while open. Typed characters filter,
 * arrows and Ctrl+N/P move, Enter picks, Esc closes. What each key does is worked out here, as a
 * plain function of the picker and its rows; `Nav` applies the outcome.
 */
import type { Text } from "../lib/copy";
import type { FuzzyMatch } from "@context/ui/keys";

export interface PickerItem {
  readonly value: string;
  readonly label: Text;
  /** A second, quieter column: a provider's state, "default" on a model. */
  readonly detail?: Text;
}

/**
 * Rows made from the query rather than fuzzy-filtered from a fixed list: the folder browser.
 * Every hook is optional except `rows`.
 */
export interface PickerSource {
  /** The rows for this query, best first. Reactive: it may read state that loads later. */
  rows(query: string): FuzzyMatch<PickerItem>[];
  /** The row a query lands on until the reader moves. Default: the first. */
  autoIndex?(query: string, rows: readonly FuzzyMatch<PickerItem>[]): number;
  /**
   * Enter on a row. A string becomes the new query and the picker stays open (into a folder);
   * null picks the row.
   */
  enter?(query: string, item: PickerItem): string | null;
  /**
   * Tab: the completed query, or null to leave it. `chosen` says whether the reader moved to
   * `item` or it is only where the query landed. Without this hook Tab moves down.
   */
  complete?(query: string, item: PickerItem | undefined, chosen: boolean): string | null;
  /** The line shown when there are no rows. */
  empty?(query: string): Text;
}

export interface PickerSpec {
  readonly title: Text;
  readonly items: readonly PickerItem[];
  /** The value chosen now; the list opens on it. */
  readonly current?: string;
  /** `query` is what was typed, for a picker that takes text, such as a password. */
  readonly onPick: (value: string, query: string) => void;
  /** Esc, Ctrl+C, or another picker replacing this one. */
  readonly onCancel?: () => void;
  /** Shows the query as dots: a password prompt. */
  readonly secret?: boolean;
  /** Replaces fuzzy filtering of `items`. */
  readonly source?: PickerSource;
  /** The query the picker opens with. */
  readonly query?: string;
}

export interface Picker extends PickerSpec {
  readonly query: string;
  /** Position in the rows, or null to follow the source's `autoIndex` as rows change. */
  readonly index: number | null;
}

/** The picker as a key finds it: its rows for the query, and the highlighted one. */
export interface PickerState {
  readonly picker: Picker;
  readonly matches: readonly FuzzyMatch<PickerItem>[];
  readonly current: number;
}

export type PickerOutcome =
  | { readonly type: "none" }
  | { readonly type: "close" }
  | { readonly type: "update"; readonly picker: Picker }
  | { readonly type: "pick"; readonly value: string };

const NONE: PickerOutcome = { type: "none" };

const MOVES = new Map<string, number>([
  ["<Down>", 1],
  ["<C-n>", 1],
  ["<C-j>", 1],
  ["<Up>", -1],
  ["<C-p>", -1],
  ["<C-k>", -1],
  ["<S-Tab>", -1],
  ["<PageDown>", 8],
  ["<PageUp>", -8],
]);

const EDITS = new Map<string, (query: string) => string>([
  ["<BS>", (query) => query.slice(0, -1)],
  ["<C-u>", () => ""],
  ["<Space>", (query) => `${query} `],
]);

const moved = ({ picker, matches, current }: PickerState, delta: number): PickerOutcome =>
  matches.length === 0
    ? NONE
    : { type: "update", picker: { ...picker, index: Math.max(0, Math.min(matches.length - 1, current + delta)) } };

/** A new query starts the highlight over: it follows the source's `autoIndex` again. */
const queried = (picker: Picker, query: string): PickerOutcome =>
  query === picker.query ? NONE : { type: "update", picker: { ...picker, query, index: null } };

function entered({ picker, matches, current }: PickerState): PickerOutcome {
  const chosen = matches[current];
  if (!chosen) return NONE;
  const next = picker.source?.enter?.(picker.query, chosen.item) ?? null;
  return next === null ? { type: "pick", value: chosen.item.value } : queried(picker, next);
}

function tabbed(state: PickerState): PickerOutcome {
  const { picker, matches, current } = state;
  if (!picker.source?.complete) return moved(state, 1);
  const next = picker.source.complete(picker.query, matches[current]?.item, picker.index !== null);
  return next === null ? NONE : queried(picker, next);
}

/** What a key does in the open picker. Held keys never pick. */
export function pickerStep(state: PickerState, name: string, repeat: boolean): PickerOutcome {
  if (name === "<Esc>" || name === "<C-c>") return { type: "close" };
  const move = MOVES.get(name);
  if (move !== undefined) return moved(state, move);
  const edit = EDITS.get(name);
  if (edit) return queried(state.picker, edit(state.picker.query));
  if (name === "<CR>") return repeat ? NONE : entered(state);
  if (name === "<Tab>") return tabbed(state);
  // A printable key (one code point) types into the query.
  return /^.$/u.test(name) ? queried(state.picker, state.picker.query + name) : NONE;
}
