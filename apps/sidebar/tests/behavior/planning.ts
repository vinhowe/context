// More of the script, after dayplan.ts: a name written onto the day is what's called that (a
// thread, something planned lately), not something new; a name that's none of them is new.
import { k, S, t } from "./script.ts";

S(
  "Esc, q, p, Groceries ↵: Groceries itself on the plan, not a new entry",
  k("Escape", "q", "p"),
  t("Groceries"),
  k("Enter", "Enter"),
);
S("p, a new name and a length, ↵ ↵: something new, on the plan", k("p"), t("call the bank 10m"), k("Enter", "Enter"));
