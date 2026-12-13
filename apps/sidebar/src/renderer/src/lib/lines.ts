// What the outline's lines are (outline.ts makes them, crossposts.ts groups them): rows (each an
// entry), cross-post group headers, section headings, and quiet lines. j/k stop on every line;
// keys about entries act only on rows.
import type { Id } from "$shared/model";
import type { HeadingLine } from "./headings";
import type { Row, Section } from "./outline";

export interface CrossPost {
  id: Id;
  /** Full unelided path (`a / b / leaf`) for tooltips and accessibility. */
  title: string;
  /** Ancestor segment labels (omitted for top-level, buffer, or private-masked labels). */
  trail?: readonly string[];
  /** Leaf display label (actual target thread name). */
  leaf?: string;
  /** True when this parent represents a private thread scope (rendered with hollow bullet). */
  private?: boolean;
}

/** Not an entry: a selectable, foldable parent header grouping consecutive sibling rows that share
 *  the same cross-post parents (e.g. `🔁 research`). */
export interface GroupLine {
  key: string;
  depth: number;
  visualDepth: number;
  expanded: boolean;
  section: Section | null;
  context: Id | null;
  parentKey: string | null;
  parents: readonly CrossPost[];
  count: number;
  firstEntry: Id;
  /** True when this group encapsulates private entries viewed from outside (auto-collapsed, inline peek). */
  private?: boolean;
}

/** Not an entry: one line standing for By area's quiet areas, or a thread's crossed-off entries
 *  ("3 closed"), opened like a fold. */
interface QuietLine {
  key: string;
  depth: 0;
  visualDepth: number;
  expanded: boolean;
  section: Section | null;
  quiet: number;
  /** What they are, when they're crossed off: "closed". */
  words?: string;
}

/** What j/k move through: rows, cross-post group headers, section headings, and the quiet line. */
export type Line = Row | GroupLine | HeadingLine | QuietLine;
export const isRow = (l: Line | undefined): l is Row => !!l && "entry" in l;
export const isGroup = (l: Line | undefined): l is GroupLine => !!l && "parents" in l;
