// Every feature of the sidebar a person can use, by a name that keeps its meaning: what usage
// records count (usage.ts) and what the usage report reads them against. Like an event type, a
// name is never reused for a new meaning: when a key or a command comes to mean something else,
// the new meaning gets a new name, so what was counted before still means what it meant (`:done`
// once finished a thread; `:pin` once docked the window). Grouped by area; each says in plain
// words how it's reached. No imports: the report, run by Node on neutron, reads this file as is.

export const AREAS = {
  Moving: {
    "move.line": "j k, ↓ ↑",
    "move.ends": "gg G",
    "move.half-page": "⌃d ⌃u",
    "fold.open": "l, →, zo: open a fold (again: step in), or a long entry in full",
    "fold.close": "h, ←, zc: fold, or up to the thread row",
    "fold.toggle": "za, or clicking a fold's arrow or “N more lines”",
    "fold.open-all": "zR",
    "fold.close-all": "zM",
  },
  "Going places": {
    "finder.go": "Space ;",
    "nav.previous": "⌃6",
    "nav.back": "-",
    "nav.up": "_",
    "row.enter": "↵: into a thread, append to an entry, or a pin's thread; double-click a thread",
    "nav.today": "q, :leave and the like, or clicking “N in no thread”",
    "cycle.step": "⌥Tab ⌥⇧Tab",
    "cycle.switch": "⌥Tab: releasing ⌥ switches",
    "cycle.cancel": "⌥Tab: Esc stays put",
    summon: "right ⌘ twice (⌥Space without Accessibility)",
    yield: "⇧Esc, :q",
  },
  Threads: {
    "thread.go": ":e :edit :t :thread",
    "thread.new": ":new",
    "thread.new-inside": "N, :sub :child",
    "thread.private": ":private, a thread out of sight from everywhere else (or not any more)",
    "thread.bytime": ":bytime: a thread in your order back in the order things were written",
    "move.section": "} and {: to the next or previous section at Today",
    "fold.section": "zf: a section at Today folded (a click on its heading too)",
    "section.chip": "a section's chip in Today's summary line: opened and gone to",
    "write.window": "gw: an entry in a tab of the writing window (⌘⇧↵ from the entry box)",
    "write.tab": "⌃⇥ ⌃⇧⇥, ⌘1–9, gt gT, or a click: another of the writing window's tabs",
    "write.tab-close": "⌘W, or a tab's ×: a tab of the writing window closed",
    "write.tab-reopen": "⌘⇧T: the writing window's last closed tab, open again",
    "thread.split-off": "S: the selected entry (or a V run) split off into a thread of its own, and in",
    "range.start": "V: a run of entries for S",
    "thread.in": "F, :in",
    "thread.rename": ":rename",
    "thread.notes": ":notes (or the notes' ⤢): the thread's notes in a window of their own",
    "thread.open": "+: a thread kept out of planning, or back in (:open: open, a finished one too)",
    "thread.finish": ":finish",
    "thread.let-go": ":letgo :drop",
    "thread.delete": ":delete",
    "focus.record": "t",
    "focus.tracking": "T, or clicking the timer",
  },
  Writing: {
    "write.new": "o O",
    "write.send": "⌘↵ or :w in the entry box",
    "write.drop-link": "a link dropped anywhere on the sidebar: into the entry box",
    "write.picture": "⌘V or a drop of a picture in an editor: kept, and shown where it was put",
    "write.stance": "⌘1–5",
    "write.stance-clear": "⌘0, or the stance chip's ×",
    "write.find-thread": "⌘T",
    "write.clear-threads": "⌘⇧T",
    "write.remove-thread": "a thread chip's ×",
    "write.unpin": "the pin chip's ×",
    "write.off-today": "the on today chip's ×",
    "write.leave-empty": "Esc in an empty entry box",
    "mention.thread": "# and a thread (again: takes it out)",
    "mention.new-thread": "# and a new thread",
    "mention.stance": "#1–5",
    "mention.pin": "#pin",
    "mention.today": "#today: on today's plan once sent",
    "mention.dismiss": "Esc in the # picker",
    "preview.filter": "⇥ with a stance: filter to the other side",
    capture: "s, :capture, ⌥S",
    "capture.cancel": "Esc while capturing",
  },
  Editing: {
    "edit.in-place": "i I a A",
    "edit.normal-mode": "e",
    "edit.notes": "b, or double-clicking the notes",
    "edit.plain": ":plain, in the : line or while writing: markdown as typed, on this device (again: live preview)",
  },
  Filing: {
    "file.also": "f",
    "file.move": "m",
    "row.remove": "dd: out of the thread; at Today off the plan, not that day, skipped or unpinned",
    "row.delete": "D",
    "stance.set": "1–5",
    "stance.clear": "0",
    undo: "u ⌘Z",
    redo: "⌃r ⌘⇧Z",
    yank: "yy",
    "open.image": "gx, or double-clicking an image",
    "open.link": "clicking a link",
    "ref.insert": "[[ in an editor: a reference to an entry, found by what it says",
    "ref.follow": "clicking a reference's chip, or gd on it while editing",
  },
  "The day": {
    "plan.commit": "c, :commit",
    "plan.move":
      "J K: a row of the day's plan down or up (a time it had goes; a part of the day too, if it can't keep it there); in a thread, an entry, the thread in your order from then on",
    "plan.done": "x",
    "plan.todo": "C",
    "plan.done-saying": "X, :done",
    "plan.defer": ">, :defer",
    "plan.run": "r: run the selected row of today's plan (what else is running stops), or stop it; R: run it alongside",
    "plan.left": ":left (c on a row worked on): what's left of it",
    "plan.with": ":with <row>: planned alongside another of the day's rows (:with alone: on its own again)",
    "plan.add":
      "p, or o or O on the Plan: lines onto the day, one after another, where the line was (in a thread, the entry box on today)",
    "challenge.predict":
      ":predict calmer, more present: how it'll feel, said before trying it (a challenge); :predict alone: none",
    "challenge.answer": "X on a challenge: how it went, then y p n, whether as predicted",
    "week.aim":
      "the week's add line at Today (p on This week): an aim for the week, a thread's name or a new one, a rough length if said",
    "month.aim": "the month's add line at Today (p on This month): the same, for the month",
    "span.move": "wd ww wm: the selected row moved to the day, the week or the month (off where it was)",
    "plan.today":
      ":today Breakfast 30m (with <row>): onto the day's plan in one go, by its name what was planned lately or a thread, else something new",
    "plan.due": ":due fri (5d): due that day, starting that long before it (three days unless said); :due none",
    "plan.lead": "L, :lead 5d: how long before it's due you'd start (three days unless said), whosever the date",
    "day.step": "[ ]",
  },
  Pins: {
    "pin.pin": "P, :pin",
    "pin.unpin": ":unpin",
    "pin.jump": "gp, or clicking a pin in the strip at the top",
    "goto.entry": "gd: to where the selected entry lives, selected there",
    "fold.earlier": 'clicking a fold\'s "N earlier, ↵ to go in"',
    "pins.view": "g' (before, '), or \"+N more pinned\" in the strip",
    "threads.view": 'gt, :threads, or "N in no thread": Recent, By area and No thread',
    "log.view": "gL: the day's log, everything written that day from every thread",
    glance: "gl: the month, the week, today, tomorrow and the day after, side by side (again: back to one)",
    "pane.split": "⌃w v (or s): the pane you're in split, the same beside it",
    "pane.move": "⌃w h l, ⌃h ⌃l, ⌃w w W p t b (⌃ held or not): into another pane, or a click on it",
    "pane.close": "⌃w c (or q): the pane you're in closed",
    "pane.only": "⌃w o: only the pane you're in",
  },
  Filter: {
    // (filter.open meant / while / covered only the thread's own entries; that's g/ now, so the
    // name stays with that meaning, and / inside threads is a new name.)
    "filter.open": "g/: the line on this thread's own entries only (at Today, those in no thread)",
    "filter.deep": "/: the line on this thread and everything inside it (at Today, everything)",
    "filter.edit": "clicking the filter in the bar at the top to change it",
    "filter.relevant": "': everything emotionally relevant here and inside, #1-5 #pin (again: none)",
    "filter.pins": '": pins only, here and inside, #pin (again: none)',
    "filter.set": "↵ on the / line",
    "filter.clear": "Esc (in the / bar, or in the log while one is on), the bar's ×, or ↵ on an empty / line",
    "filter.invalid": "a / line that isn't a filter",
    "filter.history": "↑ ↓ on the / line",
  },
  Window: {
    "window.dock": "⌥P, :dock :float, or clicking docked/floating",
    "window.hide": "⌥⇧P, H, :hide",
    "window.side": ":side",
    "window.width": ":width",
  },
  Sync: {
    "server.switch": ":dev, :prod: start again on the sandbox hub, or the real one",
  },
  App: {
    help: "?, :help, or clicking ?",
    "help.search": "typing in ? to find a key",
    "line.command": ":",
    "line.cancel": "Esc or ⌫ leaving the : or / line without running it",
    "command.unknown": "a : command that doesn't exist",
    escape: "Esc in normal mode",
    "key.unbound": "a key that does nothing in normal mode",
    "app.devtools": "⌘⌥I",
  },
  Mouse: {
    "click.row": "selecting a row",
    "click.still-in": "the thread you're still in, in the header",
    "click.parent": "a thread this one is in, in the header",
    "click.stack": "the ⌥Tab stack in the header",
    "click.also-in": "an entry's other threads",
    "click.pin-thread": "a pin's thread",
    "click.row-thread": "a filtered row's thread",
    "click.visit": "where a visit went next",
    "click.area-dot": "an area named on a thread in Today’s Recent: into that area",
    "click.quiet": "Today's “N quiet threads” line: open or fold it",
  },
  Pedals: {
    "pedal.new": "F13: starting something else (its name box opens)",
    "pedal.unnamed": "F13 twice: the name box closed, the task unnamed",
    "pedal.name": "a task named in its box",
    "pedal.create": "a new task made from the picker, named as typed",
    "pedal.instead": "F13's box: an earlier task gone back to instead of the new one",
    "pedal.drop": "a task dropped from the box (⌘⌫), a mistake",
    "pedal.pick": "F16: the box to pick a task to go back to",
    "pedal.untask": "F16 with its box open: out of tasks altogether",
  },
  Automatic: {
    "auto.away": "away for 30 minutes: out of the thread",
    "auto.fullscreen": "out of a fullscreen app's way",
  },
} as const;

/** The finder (Switcher), by what it was opened for, and how each opening ended. */
export const FINDER_PURPOSES = {
  go: "Space",
  dest: "⌘T",
  file: "f",
  move: "m",
  child: "N",
  in: "F",
  up: "_",
} as const;
const FINDER_ENDS = { pick: "picked", create: "made a new thread", cancel: "closed without picking" } as const;
export type FinderPurpose = keyof typeof FINDER_PURPOSES;
type FinderFeature = `finder.${FinderPurpose}.${keyof typeof FINDER_ENDS}` | "finder.go.none";

type Areas = typeof AREAS;
export type Feature = { [A in keyof Areas]: keyof Areas[A] }[keyof Areas] | FinderFeature;

export interface Info {
  /** An area of AREAS, or "Finder". */
  area: string;
  /** How it's reached, in plain words. */
  how: string;
}

const finderInfo = (): [string, Info][] => [
  ...Object.entries(FINDER_PURPOSES).flatMap(([purpose, key]) =>
    Object.entries(FINDER_ENDS).map(([end, said]): [string, Info] => [
      `finder.${purpose}.${end}`,
      { area: "Finder", how: `${key} finder: ${said}` },
    ]),
  ),
  ["finder.go.none", { area: "Finder", how: "Space finder: the No thread row" }],
];

/** The areas in the order they're listed. */
export const AREA_ORDER: readonly string[] = [...Object.keys(AREAS), "Finder"];

const INFO = new Map<string, Info>([
  ...Object.entries(AREAS).flatMap(([area, features]) =>
    Object.entries(features).map(([id, how]): [string, Info] => [id, { area, how }]),
  ),
  ...finderInfo(),
]);

export const isFeature = (x: unknown): x is Feature => typeof x === "string" && INFO.has(x);

/** Every feature, in the table's order. */
export const FEATURES: readonly Feature[] = [...INFO.keys()].filter(isFeature);

export const infoOf = (f: string): Info | undefined => INFO.get(f);
