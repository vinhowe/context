// The script the renderer is driven through: each step is a label and some actions; a snapshot
// of what's visible follows every step. It covers the README's keys, folds and in-place editing,
// the composer and # picker, every finder purpose, ⌥Tab, summon/yield, captures, the header and
// mode-line buttons, pushes from main, and every `:` command. Add steps at the end, so existing
// steps keep their numbers in the golden record.

export type Action = { key: string } | { type: string } | { js: string } | { click: string } | { wait: number };
export interface Step {
  label: string;
  do: Action[];
}

const k = (...keys: string[]): Action[] => keys.map((key) => ({ key }));
const t = (type: string): Action => ({ type });
const js = (code: string): Action => ({ js: code });
const emit = (channel: string, payload: unknown): Action =>
  js(`window.__test.emit(${JSON.stringify(channel)}, ${JSON.stringify(payload)})`);
/** An entry written during the run, found by its text (its id is made at runtime). */
const written = (text: string): string =>
  `window.__test.log.find((e) => e.type === "create" && e.data.text === ${JSON.stringify(text)})?.data.entry`;
/** A keydown the browser itself would swallow (⌃R, ⌃6), dispatched straight to the focus. */
const kd = (key: string, code: string, mods: Record<string, boolean> = {}): Action =>
  js(
    `document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(key)}, code: ${JSON.stringify(code)}, bubbles: true, cancelable: true, ...${JSON.stringify(mods)} }))`,
  );
const cmd = (line: string): Action[] => [...k(":"), t(line), ...k("Enter")];

export const STEPS: Step[] = [];
const S = (label: string, ...actions: (Action | Action[])[]) => STEPS.push({ label, do: actions.flat() });

S("start");
S("j", k("j"));
S("k k k", k("k", "k", "k"));
S("gg", k("g", "g"));
S("G", k("G"));
S("C-u", k("Control+u"));
S("C-d", k("Control+d"));
S("arrows", k("ArrowUp", "ArrowUp", "ArrowDown"));
S("gg l (open jobs fold)", k("g", "g", "l"));
S("l (step in)", k("l"));
S("h (to parent)", k("h"));
S("h (fold)", k("h"));
S("za", k("z", "a"));
S("zR", k("z", "R"));
S("zM", k("z", "M"));
S("zo zc", k("z", "o", "z", "c"));
S("j j l (long entry)", k("j", "j", "l"));
S("h (cap long)", k("h"));
S("k Enter (append e1)", k("k", "Enter"));
S("type in edit", t(" more"));
S("Esc (normal)", k("Escape"));
S("Esc (save)", k("Escape"));
S("i edit start", k("i"), t("X "));
S("ctrl-enter save", k("Meta+Enter"));
S("e (normal edit)", k("e"));
S("j handoff down", k("j", "j", "j"));
S("k handoff up", k("k", "k"));
S("Esc leave", k("Escape"));
S("a then :q!", k("a"), t("zzz"), k("Escape"), k(":"), t("q!"), k("Enter"));
S("b (body edit)", k("b"));
S("body type + save", t(" plus"), k("Escape", "Escape"));
S("o (composer)", k("o"));
S("type with #", t("new entry #"));
S("# query jo", t("jo"));
S("# down/up", k("ArrowDown", "ArrowUp", "Control+n", "Control+p"));
S("# Enter picks", k("Enter"));
S("# again lists", t(" #"));
S("# Esc dismisses", k("Escape"));
S("type more", t("x"));
S("#3 stance", t(" #3"), k("Enter"));
S("#newthing create", t(" #Newthing"), k("Enter"));
S("ctrl-enter submit", k("Meta+Enter"));
S("Esc empty composer", k("Escape"));
S("O composer, ctrl+t dest", k("O"), k("Meta+t"));
S("dest finder type", t("rec"));
S("dest Enter", k("Enter"));
S("ctrl+1 stance", k("Meta+1"));
S("ctrl+1 again", k("Meta+1"));
S("ctrl+3 ctrl+0", k("Meta+3"), k("Meta+0"));
S("ctrl+3 again", k("Meta+3"));
S("ctrl+shift+t clears", k("Meta+Shift+T"));
S("Esc composer", k("Escape"));
S("stance 1..5 0", k("G", "k", "1"), k("2"), k("3"), k("4"), k("5"));
S("stance 0", k("0"));
S("yy", k("y", "y"));
S("gx on image", k("G", "g", "x"));
S("f file", k("k", "f"));
S("file type groc Enter", t("groc"), k("Enter"));
S("m move", k("m"));
S("move type rec Enter", t("rec"), k("Enter"));
S("u", k("u"));
S("C-r", kd("r", "KeyR", { ctrlKey: true }));
S("D-z", k("Meta+z"));
S("D-Z", k("Meta+Shift+Z"));
S("dd", k("g", "g", "j", "d", "d"));
S("u after dd", k("u"));
S("D delete", k("D"));
S("u after D", k("u"));
S("Space finder", k("Space"));
S("finder no thread query", t("no thread"));
S("finder unfiled query", k("Control+a"), t("unfiled"));
S("finder Esc", k("Escape"));
S("; finder job Enter", k(";"), t("job"), k("Enter"));
S("C-6", kd("6", "Digit6", { ctrlKey: true }));
S("- back", k("-"));
S("- back again", k("-"));
S("_ up from jobs", k("Space"), t("job"), k("Enter"), k("_"));
S("N child", k("N"));
S("N type + Enter", t("Sub one"), k("Enter"));
S("F in", k("F"));
S("F type groc Enter", t("groc"), k("Enter"));
S("F again, pick marked", k("F"), t("groc"), k("Enter"));
S("_ several parents", k("F"), t("job"), k("Enter"), k("F"), t("blog"), k("Enter"), k("_"));
S("_ picker Esc", k("Escape"));
S("t", k("t"));
S("T off", k("T"));
S("go elsewhere tracking off", k("Space"), t("groc"), k("Enter"));
S("t record", k("t"));
S("Space go recipes", k("Space"), t("recipes"), k("Enter"));
S("T on", k("T"));
S("q leave", k("q"));
S("q again", k("q"));
S("root j k", k("j", "j", "k"));
S("root G gg", k("G"), k("g", "g"));
S("root Enter thread", k("Enter"));
S("q, Space No thread row", k("q"), k("Space"));
S("finder at root", t("no"));
S("Esc, go blog, Space No thread", k("Escape"), k("Space"), t("blog"), k("Enter"), k("Space"));
S("Enter on No thread", k("Control+a"), k("Backspace"), k("Enter"));
S("- back to blog", k("-"));
S(":rename", cmd("rename Blog renamed"));
S(":done", cmd("done"));
S(":open", cmd("open"));
S(":letgo", cmd("letgo"));
S(":open again", cmd("open"));
S(":in Groceries", cmd("in Groceries"));
S(":in nothing", cmd("in Nowhere"));
S(":in (finder)", cmd("in"));
S("Esc", k("Escape"));
S(":sub", cmd("sub kid"));
S(":sub no arg", cmd("sub"));
S(":e existing", cmd("e Job apps"));
S(":t new", cmd("t Brand new"));
S(":new", cmd("new Fresh"));
S(":new no arg", cmd("new"));
S(":pin/:unpin", cmd("unpin"));
S(":pin", cmd("pin"));
S(":side left", cmd("side left"));
S(":side bogus", cmd("side up"));
S(":side right", cmd("side right"));
S(":width bad", cmd("width 100"));
S(":width ok", cmd("width 300"));
S(":help", cmd("help"));
S("help q", k("q"));
S(":hide", cmd("hide"));
S(":capture", cmd("capture"));
S(":bogus", cmd("bogus"));
S(":q", cmd("q"));
S(": then BS", k(":"), k("Backspace"));
S(": then Esc", k(":"), t("abc"), k("Escape"));
S(":delete", cmd("delete"));
S("u", k("u"));
S(":leave", cmd("leave"));
S(":rename at root", cmd("rename x"));
S(":delete at root", cmd("delete"));
S(":sub at root", cmd("sub x"));
S(":in at root", cmd("in x"));
S("N at root", k("N"));
S("F at root", k("F"));
S("_ at root", k("_"));
S("- at root", k("-"));
S("? help", k("?"));
S("? closes", k("?"));
S("? Esc", k("?"), k("Escape"));
S("Esc normal", k("Escape"));
S("s capture", k("s"));
// (- at root went back to Brand new: the next steps are in a thread, so a summon writes.)
S("summon composer in Brand new", emit("win:summon", { kind: "composer" }));
S("Esc to normal, o and submit", k("Escape", "o"), t("rootless"), k("Meta+Enter"));
S("Esc", k("Escape"));
S(
  "summon caption for the entry just written",
  js(`window.__test.emit("win:summon", { kind: "caption", entry: ${written("rootless")} })`),
);
S("caption type + save", t("cap "), k("Meta+Enter"));
S("captured push", emit("capture:done", "e6"));
S("u after captured", k("u"));
S("cycle start", emit("win:cycle", { phase: "start", delta: 1 }));
S("cycle step", emit("win:cycle", { phase: "step", delta: 1 }));
S("cycle step back", emit("win:cycle", { phase: "step", delta: -1 }), emit("win:cycle", { phase: "step", delta: 1 }));
S("cycle commit", emit("win:cycle", { phase: "commit" }));
S("cycle start back", emit("win:cycle", { phase: "start", delta: -1 }));
S("cycle cancel", emit("win:cycle", { phase: "cancel" }));
S("summon composer in thread", emit("win:summon", { kind: "composer" }));
S("type, yielding", t("draft"), emit("win:yielding", null));
S("finder then yielding", k("Space"), emit("win:yielding", null));
S("editing then summon", k("G", "i"), t("edit "), emit("win:summon", { kind: "composer" }));
S("Esc out", k("Escape"), k("Escape"));
S("click row", js(`document.querySelector("main [data-entry]")?.click()`));
S("help button", { click: "button[title='Keys (?)']" });
S("help button again", { click: "button[title='Keys (?)']" });
S("pin button", { click: "button[title='Option-P']" });
S("tracking button", { click: "header button[title^='Focus tracking']" });
S("tracking button again", { click: "header button[title^='Focus tracking']" });
S("status push", emit("wm:changed", { pinned: true, side: "left", native: true, trusted: false }));
S("sync offline", emit("sync:changed", { state: "offline", pending: 3, lastSync: "2026-10-03T14:00:00.000Z" }));
S("sync pending", emit("sync:changed", { state: "online", pending: 2 }));
S(
  "remote focus event",
  emit("store:events", [
    {
      id: "R1",
      type: "focus",
      v: 1,
      at: "2026-10-03T15:00:00.000Z",
      actor: "you",
      device: "other",
      data: { thread: "groc" },
    },
  ]),
);
S("wait for flash expiry", { wait: 3000 });
S(
  "q to root, summon composer (navigate)",
  k("Escape"),
  js("document.getElementById('app').firstElementChild.focus()"),
  k("q"),
  emit("win:summon", { kind: "composer" }),
);
S("o at root, submit with no thread", k("o"), t("rootless entry"), k("Meta+Enter"));
S("chip at root while focused", t("x"));
S("Esc Esc", k("Escape", "Escape"));
S("summon caption at root", emit("win:summon", { kind: "caption", entry: "e7" }));
S("caption save", t("cap "), k("Meta+Enter"));
S(":wm", cmd("wm"));
S("tracking off at root, go, still-in chip", k("T"), k("Space"), t("groc"), k("Enter"));
S(
  "still-in click",
  js(
    `[...document.querySelectorAll("header button")].find((b) => b.previousElementSibling?.textContent === "still in")?.click()`,
  ),
);
S(
  "parent chip click",
  js(
    `[...document.querySelectorAll("header div")].find((d) => d.firstElementChild?.textContent === "in")?.querySelector("button")?.click()`,
  ),
);
S("behind chip click", js(`document.querySelector("header div[title^='Option-Tab'] button")?.click()`));
S("focus mark badge click", js(`document.querySelector("main [data-slot=badge]")?.click()`));
S("thread row chevron", k("q"), js(`document.querySelector("main [data-entry] button")?.click()`));
S(
  "thread row dblclick",
  js(
    `document.querySelector("main [data-entry] button + button")?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`,
  ),
);
S(
  "notes dblclick",
  js(`document.querySelector("section .prose-entry")?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`),
);
S("Esc Esc", k("Escape", "Escape"));
S("long scroll: G then gg", k("G"), k("g", "g"));
S("C-d C-d", k("Control+d", "Control+d"));

// ---- Today: the day's plan
/** A fact from another device. */
const remote = (id: string, type: string, at: string, data: unknown): Action =>
  emit("store:events", [{ id, type, v: 1, at, actor: "you", device: "other", data }]);

S("q to Today", k("q"));
S("c on a thread: the line to edit", k("g", "g", "j", "j", "c"));
S("Enter: on today's plan", k("Enter"));
S("c again: 1h 15:00", k("c"), k("Control+a"), t("commit 1h 15:00"), k("Enter"));
S("c shows what's committed", k("c"));
S("Esc", k("Escape"));
S("x: done", k("x"));
S("x again: not done", k("x"));
S("u: done again", k("u"));
S("> opens the line", k(">"));
S("fri waiting on Sam", t("fri waiting on Sam"), k("Enter"));
S("finder: until Fri", k("Space"), t("job"));
S("into it: the reason, until Fri", k("Enter"));
S("q: waiting for later days", k("q"));
S(
  "another device: yesterday's plan, unsettled",
  remote("R2", "commit", "2026-10-02T16:00:00.000Z", { entry: "groc", day: "2026-10-02" }),
);
S(
  "another device: put off until today",
  remote("R3", "schedule", "2026-10-03T14:30:00.000Z", { entry: "e7", opens: "2026-10-03" }),
);
S("in and q: lands on the first row about the day", k("Space"), t("recipes"), k("Enter"), k("q"));
S("dd on From yesterday: dropped", k("d", "d"));
S("u", k("u"));
S("dd on Suggested: not today", k("j", "d", "d"));
S("u", k("u"));
S("x on From yesterday: done that day", k("g", "g", "x"));
S("u", k("u"));
S("x on an entry in no thread: on the plan, done", k("G", "x"));
S("tracking on, into Recipes", k("T"), k("Space"), t("recipes"), k("Enter"));
S(":commit 1m on the thread you're in", cmd("commit 1m"));
S("two minutes in: past the limit", { wait: 150000 }); // (the clock ticks every 30s)
S("q: the plan row past its limit", k("q"));
S(":commit soon", cmd("commit soon"));
S(":defer today", cmd("defer today"));
S(":defer with no day", cmd("defer"));
