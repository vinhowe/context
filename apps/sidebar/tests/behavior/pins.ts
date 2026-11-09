// More of the script, after days.ts (then nav.ts and filter.ts): pins. P and :pin in a thread,
// renewing, always, :unpin and undo; #pin in the entry box; pins from another device whose terms
// are over, due in Today; P where there's no thread; the pins view (g'); and the stance preview,
// pins first. New steps go at the end of the last file drive.ts loads; how actions are written is
// in script.ts.
import { cmd, k, kd, remote, row, S, t } from "./script.ts";

// ---- P in a thread (the script so far ends in Blog renamed)
S("P on an entry in a thread: the line on pin 1w", row("X First thought about the blog more"), k("P"));
S("↵: pinned for a week, a pin on its row", k("Enter"));
S("P again: the line on its term", k("P"));
S("Esc Esc: closed, nothing changed", k("Escape", "Escape"));
S(":pin always", cmd("pin always"));
S(":pin with a term that doesn't read", cmd("pin someday"));
S(":unpin", cmd("unpin"));
S(":unpin again: not pinned", cmd("unpin"));
S("u: pinned again, always", k("u"));

// ---- #pin in the entry box
// (⌘A first: the entry box keeps whatever an earlier step left in it.)
S("#pin: offered, for a week", k("o", "Meta+a"), t("keep the reader in mind #pin"));
S("#pin 2w: only the pin, for two weeks", t(" 2w"));
S("↵: the chip, pin 2w", k("Enter"));
S("⌘↵: written, filed and pinned", k("Meta+Enter"));
S("Esc: the outline, the new entry pinned", k("Escape"));
S("u: the entry and its pin, one undo", k("u"));
S("⌃r: both back", kd("r", "KeyR", { ctrlKey: true }));

// ---- A finished thread's pin
S("P in Fresh (finished)", k("Space"), t("fresh"), k("Enter"), row("drafted section one"), k("P"), k("Enter"));

// ---- Pins due, in Today: pinned on another device, their terms over (a pin can't be older than
// its entry, and the seed's entries are only days old)
S(
  "another device: bridge entry pinned in Job apps until today",
  remote("R5", "pin", "2026-10-03T12:00:00.000Z", { entry: "e8", thread: "jobs", until: "2026-10-03" }),
);
S(
  "another device: milk pinned in Groceries until yesterday",
  remote("R6", "pin", "2026-10-02T16:00:00.000Z", { entry: "e3", thread: "groc", until: "2026-10-02" }),
);
S("q: Pins due, after Suggested, longest due first", k("q"));
S("P on a pin that's due: the line on pin 1w", row("bridge entry"), k("P"));
S("↵: renewed for a week, out of Pins due", k("Enter"));
S("u: due again", k("u"));
S("a on a pin that's due: rewritten in place", row("milk"), k("a"), t(", oat"), k("Escape", "Escape"));
S("P ↵: renewed", k("P", "Enter"));
S("dd on a pin that's due: unpinned", row("bridge entry"), k("d", "d"));
S("u: due again", k("u"));
S("P at Today opens the line for an overall pin (Esc Esc: not now)", row("Recipes"), k("P"), k("Escape", "Escape"));

// ---- The pins view
S("g': every pin, due first, then by stance, then finished threads", k("g", "'"));
S("j: the next line, the next group's heading", k("j"));
S("↵: into its thread, the pinned entry selected", row("X First thought about the blog more"), k("Enter"));
S("g': the pins view over the thread", k("g", "'"));
S("g' again: back in the thread", k("g", "'"));
S("g' and dd: unpinned (dd unpins here)", k("g", "'"), row("bridge entry"), k("d", "d"));
S("u", k("u"));
S("P in the pins view: the line on its term", row("keep the reader in mind"), k("P"));
S("Esc Esc, q: back in the thread", k("Escape", "Escape"), k("q"));

// ---- The stance preview: pins first
S("#2: the 4–5 self here, the pinned entry first", k("o", "Meta+a"), t("#2"), k("Enter"));
S("⌘0, Esc: no stance, the outline", k("Meta+0"), k("Escape"));

// ---- Searching ?
S("? opens with the search box", k("q"), k("?"));
S("typing narrows it: pin", t("pin"));
S("every word must match: pin due", t(" due"));
S("nothing matches", t(" zzz"));
S("Esc closes", k("Escape"));
S("? ? still toggles", k("?"), k("?"));

// ---- Pinning without the picker's ↵, and while editing in place
S("into Blog renamed", k("Space"), t("blog"), k("Enter"));
S(
  "#pin 2w then ⌘↵ without picking: sent and pinned",
  k("o", "Meta+a"),
  t("proud of how this reads #pin 2w"),
  k("Meta+Enter"),
);
S("#3 then ⌘↵: the stance applies", k("Meta+a"), t("steady now #3"), k("Meta+Enter"), k("Escape", "Escape"));
S(
  "editing in place: :pin 2w saves and pins",
  row("steady now"),
  k("a"),
  t(", still true"),
  k("Escape"),
  k(":"),
  t("pin 2w"),
  k("Enter"),
);
S("u: the pin and the edit go together", k("u"));

// ---- Pinning overall: no thread, above any one pursuit
S("q to Today; P on a thread row: pin 1w", k("q"), row("Recipes"), k("P"));
S("↵: Recipes pinned overall", k("Enter"));
S(
  "#pin at Today offers pinning overall (G: o on a Plan row is a Plan line)",
  k("G", "o", "Meta+a"),
  t("the whole point of all this #pin"),
);
S("↵ then ⌘↵: a loose entry, pinned overall", k("Enter"), k("Meta+Enter"), k("Escape", "Escape"));
S("g': the Overall group, after Due", k("g", "'"));
S("↵ on the loose one: Today, with it selected", row("the whole point of all this"), k("Enter"));
S("g' and dd on Recipes: unpinned overall, then u", k("g", "'"), row("Recipes"), k("d", "d"), k("u"));
S("q back", k("q"));

// ---- The pin chip, at Today too
S("#pin picked at Today: the chip says pin overall 1w", k("o", "Meta+a"), t("a thought #pin"), k("Enter"));
S("its ×: not pinned after all", { click: 'button[title="Don\'t pin it"]' });
S("clear and leave", k("Meta+a", "Backspace", "Escape", "Escape"));

// ---- The pinned strip: pins stay in view at the top
S("Today's strip: the overall pins; gp to the first", k("g", "g"), k("g", "p"));
S("gp again: the next", k("g", "p"));
S("into Blog renamed: its three pins", k("Space"), t("blog"), k("Enter"));
S("gp: the first, scrolled to", k("g", "p"));
S("clicking the third pin in the strip", { click: "button[title='Pinned: go to it (gp)']:nth-of-type(3)" });
S("a fourth pin: +1 more pinned", row("steady now"), k("P"), k("Enter"));
S("+1 more pinned opens every pin", { click: 'button[title="Every pin (g\')"]' });
S("q back", k("q"));
