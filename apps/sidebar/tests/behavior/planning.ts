// More of the script, after dayplan.ts: planning by name. C opens :today, offering what's been
// planned lately and the threads; picking one plans it rather than making something new.
import { k, S, t } from "./script.ts";

S("C: :today, with what can be planned by name offered", k("C"));
S("groc: Groceries, the closest", t("groc"));
S("⇥ 15m ↵: Groceries itself on the plan, not a new entry", k("Tab"), t("15m"), k("Enter"));
S("C, a new name: offered nothing, so something new", k("C"), t("call the bank 10m"), k("Enter"));
