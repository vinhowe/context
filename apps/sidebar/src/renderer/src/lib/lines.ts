// What the outline's lines are (outline.ts makes them): rows, each an entry, and the lines that
// aren't entries (By area's quiet line, Suggested's "more" line, Today's task lines), which j/k
// stop on too, though keys about entries pass them by.
import type { MoreLine } from "./lately";
import type { Row, Section } from "./outline";
import type { TaskFoldLine, TaskStretchLine } from "./tasklog";

/** Not an entry: one line standing for By area's quiet areas, opened like a fold. */
interface QuietLine {
  key: string;
  depth: 0;
  expanded: boolean;
  section: Section;
  quiet: number;
}

/** What j/k move through: rows, the quiet line, Suggested's "more" line, and the task lines. */
export type Line = Row | QuietLine | MoreLine | TaskFoldLine | TaskStretchLine;
export const isRow = (l: Line | undefined): l is Row => !!l && "entry" in l;
export const isTaskLine = (l: Line): boolean => "tasks" in l || "task" in l;
