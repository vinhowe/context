// More of the script, after dayplan.ts: a name put on today with :today is what's called that (a
// thread, something on a day lately), filed in today's thread as itself; a name that's none of them
// is something new.
import { cmd, k, S } from "./script.ts";

S(
  "Esc, q, :today Groceries: Groceries itself on today's thread, not a new entry",
  k("Escape", "q"),
  cmd("today Groceries"),
);
S(":today, a new name: something new, on today's thread", cmd("today call the bank"));
