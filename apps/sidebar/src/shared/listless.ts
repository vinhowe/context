// Which facts leave the model's kept lists alone (model.ts).
import type { EventType } from "./events";
/** Facts that change no list the model keeps (which entries are threads, in what order, what's
 *  in each, what's in no thread): the lists are kept across them. */
export const LISTLESS = new Set<EventType>([
  "mark",
  "schedule",
  "arrange",
  "order",
  "divide",
  "leave",
  "pin",
  "unpin",
  "back",
  "drop",
  "private",
  "feel",
  "due",
  "cross",
  "compare",
  "predict",
  "report",
  "remind",
  "todo",
]);
