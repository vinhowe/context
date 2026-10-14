// Which facts leave the model's kept lists alone (model.ts).
/** Facts that change no list the model keeps (which entries are threads, in what order, what's
 *  in each, what's in no thread): the lists are kept across them. (Not a choice for a day: it can
 *  make or unmake an earlier log's break, which no list shows.) */
export const LISTLESS = new Set<string>([
  "restance",
  "unfocus",
  "track",
  "mark",
  "schedule",
  "arrange",
  "divide",
  "leave",
  "estimate",
  "stand",
  "withdraw",
  "close",
  "pin",
  "unpin",
  "task",
  "back",
  "drop",
  "private",
  "feel",
  "canvas",
  "take",
  "mute",
  "wait",
  "look",
  "due",
  "cross",
  "compare",
]);
