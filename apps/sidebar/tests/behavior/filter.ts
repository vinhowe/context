// More of the script, after nav.ts (drive.ts loads this last): the / filter looking inside. / in a
// thread filters it and its sub-threads as one log, each row in its filing's thread (a chip names
// it), one row per filing; g/ only the thread's own; at Today, / is everything and g/ what's in no
// thread. #pin, fuzzy words and =word; ' and " (and again: off); g' is the pins view; gd from a
// row; the ? list matches fuzzily too. New steps go at the end of this file.
import { js, k, row, S, t, type Action } from "./script.ts";

/** The / (or g/) line on a fresh line: open it, clear what it opened on, type, ↵. */
const filter = (keys: string[], line: string): Action[] => [
  ...k(...keys),
  ...k("Escape", "c", "c"),
  t(line),
  ...k("Enter"),
];

// ---- / in a thread: it and everything inside it (Blog renamed holds Job apps)
S(
  "into Blog renamed; /bridge: both its filings, the Job apps one named",
  k("Space"),
  t("blog renamed"),
  k("Enter"),
  filter(["/"], "bridge"),
);
S("/#<=2: bridge entry only as filed in Job apps (2), and framing first", filter(["/"], "#<=2"));
S("3 on that row: its stance in Job apps, so it leaves #<=2", row("bridge entry"), k("3"));
S("u", k("u"));
S("g/: the line on the same filter, only this thread's own", k("g", "/"));
S("↵: g/#<=2, only Blog renamed's own (bridge entry is a 5 here)", k("Enter"));
S("clicking the filter: the g/ line", js('document.querySelector("button[title^=Filtered]")?.click()'));
S("Esc Esc: as it was", k("Escape", "Escape"));

// ---- ' and ": what matters, and pins
S("': #1-5 #pin, here and inside", k("'"));
S("' again: no filter", k("'"));
S('": #pin, here and inside', k('"'));
S("gd on a pin in Job apps: into Job apps, it selected", row("bridge entry"), k("g", "d"));
S("- back: Blog renamed still filtered", k("-"));
S('" again: no filter', k('"'));

// ---- Today: / is everything, g/ what's in no thread; each place keeps its own
S("q; /brdge at Today: fuzzy, everywhere, each row naming its thread", k("q"), filter(["/"], "brdge"));
S("/=brdge: exactly, nothing", filter(["/"], "=brdge"));
S("/=bridge: exactly", filter(["/"], "=bridge"));
S("into Job apps: its own filter (none); q: Today's again", k("Space"), t("job apps"), k("Enter"), k("q"));
S('": every pin, everywhere, overall ones named', k('"'));
S("g': the pins view, never filtered", k("g", "'"));
S("g' again: back, still filtered", k("g", "'"));
S('" again: no filter', k('"'));
S("': everything emotionally relevant, everywhere", k("'"));
S("j k G gg: moving in the results", k("j", "k", "G"), k("g", "g"));
S("' again: Today's sections", k("'"));
S("g/loose: only what's in no thread", filter(["g", "/"], "loose"));
S("gd on one: in no thread, at Today", row("cap loose note two, with a link"), k("g", "d"));
S("/ ↵ on an empty line: no filter", k("/"), k("Escape", "c", "c"), k("Enter"));

// ---- ? matches fuzzily too
S("? fltr: fuzzy", k("?"), t("fltr"));
S("=fltr: exactly, nothing", k("Control+a"), t("=fltr"));
S("Esc closes", k("Escape"));

// ---- A row's thread chip
S(
  "into Blog renamed, /bridge; clicking the Job apps chip: into Job apps",
  k("Space"),
  t("blog renamed"),
  k("Enter"),
  filter(["/"], "bridge"),
  { click: "button[title='Filed in Job apps']" },
);
S("- back, and the filter cleared", k("-"), k("/"), k("Escape", "c", "c"), k("Enter"));
