// More of the script, after dayplan.ts: a name written onto the day with :today is what's called
// that (a thread, something planned lately), not something new; a name that's none of them is new.
// (The add lines take free text, as written: dayplan.ts.)
import { cmd, k, S } from "./script.ts";

S("Esc, q, :today Groceries: Groceries itself on the plan, not a new entry", k("Escape", "q"), cmd("today Groceries"));
S(":today, a new name and a length: something new, on the plan", cmd("today call the bank 10m"));
