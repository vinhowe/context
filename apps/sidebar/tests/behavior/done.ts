// More of the script, after canvas.ts: what's done today, folded under Done, out of the Plan; r on
// it keeps it going (not done after all, and running again).
import { cmd, k, row, S, t } from "./script.ts";

S("q, gg, on Write the report under Done: done today, out of the Plan", k("q", "g", "g"), row("Write the report"));
S("r: going again, back in the Plan and running", k("r"));
S("u: done again, under Done", k("u"));
S("Into Recipes, :due 2d: due in two days, so it's time to start", k("Space"), t("recipes"), k("Enter"), cmd("due 2d"));
S("q: Recipes under Time to start, saying when it's due", k("q", "g", "g"), row("Recipes"));
S("dd on it: not today, so quiet till tomorrow", k("d", "d"));
S("u; :due none on it: not due any more", k("u"), row("Recipes"), cmd("due none"));
