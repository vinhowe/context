// More of the script, after dayplan.ts: planning with C, the finder for the day's plan: what's
// been planned lately and the threads; picking one plans it rather than making something new.
import { js, k, S, t } from "./script.ts";

S("C: the finder, what can be put on today's plan", k("C"));
S("groc: Groceries, the closest", t("groc"));
S("↵: Groceries itself on the plan, not a new entry", k("Enter"));
S("C, a new name and a length: offered to make, ↵ plans it", k("C"), t("call the bank 10m"), k("Enter"));
/** Errands, planned on each of the last two days from another device: 20m and done, then 25m. */
const lately = js(`(() => {
  const dayOf = (back) => {
    const d = new Date(Date.now() - 4 * 3600e3 - back * 86400e3);
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  };
  const at = new Date().toISOString();
  const f = (id, type, data) => ({ id, type, v: 1, at, actor: "you", device: "other", data });
  window.__test.emit("store:events", [
    f("pl1", "commit", { entry: "errd", day: dayOf(2), limit: 20 }),
    f("pl2", "mark", { entry: "errd", day: dayOf(2), outcome: "done" }),
    f("pl3", "commit", { entry: "errd", day: dayOf(1), limit: 25 }),
  ]);
})()`);
S("another device: Errands planned the last two days, 20m done, then 25m", lately);
S("C: Errands first, saying 25m, yesterday, not done, 2 days, in a thread", k("C"));
S("Esc: closed, nothing planned", k("Escape"));
