// What the outline's lines are (outline.ts makes them): rows, each an entry, and the lines that
// aren't entries (section headings, By area's quiet line and a thread's closed one, the "more"
// lines, Today's task lines),
// which j/k stop on too, though keys about entries pass them by.
import type { HeadingLine } from "./headings";
import type { MoreLine } from "./lately";
import type { Row, Section } from "./outline";
import type { TaskFoldLine, TaskStretchLine } from "./tasklog";

/** Not an entry: one line standing for By area's quiet areas, or a thread's crossed-off entries
 *  ("3 closed"), opened like a fold. */
interface QuietLine {
  key: string;
  depth: 0;
  expanded: boolean;
  section: Section | null;
  quiet: number;
  /** What they are, when they're crossed off: "closed". */
  words?: string;
}

/** What j/k move through: rows, section headings, the quiet line, the "more" lines, and the task
 *  lines. */
export type Line = Row | HeadingLine | QuietLine | MoreLine | TaskFoldLine | TaskStretchLine;
export const isRow = (l: Line | undefined): l is Row => !!l && "entry" in l;
