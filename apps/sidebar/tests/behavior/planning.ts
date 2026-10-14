// More of the script, after dayplan.ts: planning with C, the finder for the day's plan: what's
// been planned lately and the threads; picking one plans it rather than making something new.
import { k, S, t } from "./script.ts";

S("C: the finder, what can be put on today's plan", k("C"));
S("groc: Groceries, the closest", t("groc"));
S("↵: Groceries itself on the plan, not a new entry", k("Enter"));
S("C, a new name and a length: offered to make, ↵ plans it", k("C"), t("call the bank 10m"), k("Enter"));
