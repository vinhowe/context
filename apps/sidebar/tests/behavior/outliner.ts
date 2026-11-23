// The last of the script: the thread view as an outliner (docs/outliner.md). A thread shows what
// refers to it under Linked from, after its rows, and f files one there; gd goes into one of its
// entries and _ back up to it.
import { cmd, emit, k, row, S } from "./script.ts";

// ---- Linked from: what refers to a thread, after its rows
const link = (n: number, type: string, data: unknown) => ({
  id: `L0${String(n)}`,
  type,
  v: 1,
  at: "2026-11-21T15:00:00.000Z",
  actor: "you",
  device: "other",
  data,
});
S(
  "an entry in Blog outline refers to Groceries, from another device",
  emit("store:events", [
    link(1, "create", { entry: "lk", text: "the shopping list is in [[groc]]" }),
    link(2, "file", { entry: "lk", thread: "blog" }),
  ]),
);
S("into Groceries: it shows under Linked from, after its rows", k("q"), row("Groceries"), k("Enter"));
S("G, f: filed in Groceries, its last row", k("G", "f"));
S("u: back under Linked from", k("u"));
S("j, gd on it: to where it lives, Blog renamed, it selected there", k("j", "g", "d"));
S("_: back up to Groceries, where it came from", k("_"));

// ---- A window of its own (popout.ts): ⌃w T pops the pane you're in out (main opens it).
S("⌃w T: Groceries, in a window of its own (one pane: the sidebar keeps it)", k("Control+w", "T"));
S(":window at glance: glance in one", k("q"), cmd("window"));
