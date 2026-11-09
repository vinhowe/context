// Last, a thread in your order (threadorder.ts): J and K move an entry among the thread's rows,
// the thread is in your order from then on (a chip in the header, no days or sittings among its
// rows), what's written next comes at the end, and :bytime puts it back as written.
import { cmd, k, row, S, t } from "./script.ts";

S(
  "Esc, into Home; K on first note again: up a row, Home in your order",
  k("Escape", "Space"),
  t("home"),
  k("Enter"),
  row("first note again"),
  k("K"),
);
S("K again: up another", k("K"));
S("J: back down one", k("J"));
S("o, a new entry, ⌘↵: at the end, as anything new is", k("o"), t("a new last thing"), k("Meta+Enter", "Escape"));
S("u four times: as it was written, the chip gone", k("u", "u", "u", "u"));
S("K, then :bytime: as written again, one undo away", row("first note again"), k("K"), cmd("bytime"));
S(":bytime again: says it's as written already", cmd("bytime"));
S("u: in your order again; J on the last row: nothing below it", k("u", "G", "J"));
