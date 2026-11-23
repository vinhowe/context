// More of the script, after pins.ts: getting around. A fold opens onto all a thread holds, gd goes
// to where the selected entry lives (in its own thread, into it: docs/outliner.md).
import { chevron, emit, k, row, S } from "./script.ts";

/** Eight more entries in Groceries (it has five), as if written on another device. */
const eight = Array.from({ length: 8 }, (_, i) => {
  const entry = `g${String(i + 1)}`;
  const at = `2026-11-21T14:${String(40 + i)}:00.000Z`;
  const ev = (n: number, type: string, data: unknown) => ({
    id: `N${String(i * 2 + n).padStart(2, "0")}`,
    type,
    v: 1,
    at,
    actor: "you",
    device: "other",
    data,
  });
  return [ev(0, "create", { entry, text: `item ${String(i + 1)}` }), ev(1, "file", { entry, thread: "groc" })];
}).flat();

// ---- Folds open as an outliner's do
S("eight more in Groceries, from another device", emit("store:events", eight));
S("q, gg, and Groceries' fold at Today: all thirteen, in its order", k("q", "g", "g"), chevron("Groceries"));
S("↵ on it: into Groceries, all of it", row("Groceries"), k("Enter"));

// ---- gd: to where an entry lives
S("q; gd from inside the fold: into Groceries, it selected", k("q"), row("Groceries"), k("j"), k("g", "d"));
S("gd on a row of the thread you're in: into that entry, Groceries the thread it's in", k("g", "d"));
S("q; gd on a plan row: the thread it was first filed into", k("q"), row("Recipes"), k("g", "d"));
S(
  "q; gd on a loose entry: its row in No thread, in the threads view",
  k("q"),
  row("the whole point of all this"),
  k("g", "d"),
);
S("q, gd on a thread in no other: says so", k("q"), row("Fresh"), k("g", "d"));
