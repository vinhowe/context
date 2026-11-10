// How the script is written: a step is a label and some actions, and these build the actions.
// The steps themselves are in steps.ts, days.ts, pins.ts, nav.ts, filter.ts, mention.ts, then
// areas.ts and editing.ts (drive.ts loads them in that order). Rows are found by what they say,
// not counted with j/k, so a step still acts on the row its label names whatever sections sit
// above it; a row that isn't there fails the run rather than letting the step act on another.

/** `clock`: jump the frozen clock forward (ms), each timer due by then firing once. */
export type Action =
  | { key: string }
  | { type: string }
  | { js: string }
  | { click: string }
  | { wait: number }
  | { clock: number }
  /** Press these keys only if `when` (code) holds. */
  | { keysIf: string[]; when: string }
  /** Scroll the log up, a screen at a time, until `upTo` (code) finds something (the clock stays). */
  | { upTo: string };
export interface Step {
  label: string;
  do: Action[];
}

export const STEPS: Step[] = [];
export const S = (label: string, ...actions: (Action | Action[])[]) => STEPS.push({ label, do: actions.flat() });

export const k = (...keys: string[]): Action[] => keys.map((key) => ({ key }));
export const t = (type: string): Action => ({ type });
export const js = (code: string): Action => ({ js: code });
export const emit = (channel: string, payload: unknown): Action =>
  js(`window.__test.emit(${JSON.stringify(channel)}, ${JSON.stringify(payload)})`);
/** An entry written during the run, found by its text (its id is made at runtime). */
export const written = (text: string): string =>
  `window.__test.log.find((e) => e.type === "create" && e.data.text === ${JSON.stringify(text)})?.data.entry`;
/** A keydown the browser itself would swallow (⌃R, ⌃6), dispatched straight to the focus. */
export const kd = (key: string, code: string, mods: Record<string, boolean> = {}): Action =>
  js(
    `document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(key)}, code: ${JSON.stringify(code)}, bubbles: true, cancelable: true, ...${JSON.stringify(mods)} }))`,
  );
export const cmd = (line: string): Action[] => [...k(":"), t(line), ...k("Enter")];
/** A fact from another device. */
export const remote = (id: string, type: string, at: string, data: unknown): Action =>
  emit("store:events", [{ id, type, v: 1, at, actor: "you", device: "other", data }]);

/** The row titled `title` (a thread's name, or an entry's first line), as code that finds its
 *  element or throws: a top-level one first, else one shown under another (as in Recent). */
const shownRow = (title: string): string =>
  `[...document.querySelectorAll("main [data-row]")]
    .sort((a, b) => a.dataset.row.split("/").length - b.dataset.row.split("/").length)
    .map((r) => r.querySelector("[data-entry]"))
    .find((e) => e?.querySelector("button[title='Enter to go in'], .prose-entry")?.innerText.trim().split("\\n")[0] === ${JSON.stringify(title)})`;
const rowOf = (title: string): string =>
  `((${shownRow(title)}) ?? (() => { throw new Error(${JSON.stringify(`no row “${title}”`)}); })())`;
/** A thread at Today is in the threads view: if the row isn't on screen, gt (pressed as you
 *  would) opens that view to find it there. */
const toThreadsIf = (title: string): Action => ({
  keysIf: ["g", "t"],
  when: `!(${shownRow(title)}) && document.querySelector("header h1")?.textContent !== "Threads"`,
});
/** A day opens at its bottom, as a log does: rows far above aren't rendered until they're near
 *  view, so scroll up a step at a time (each a frame) until `title`'s row is drawn, if it's there. */
const upTo = (title: string): Action[] => [{ upTo: shownRow(title) }];
/** Select a row by its title, as a click does (the keyboard comes back to the outline). */
export const row = (title: string): Action[] => [
  ...upTo(title),
  toThreadsIf(title),
  ...downTo(title),
  js(`${rowOf(title)}.click()`),
];
/** A list read from the top (the threads view): if `title`'s row isn't drawn, scroll down a step at
 *  a time from the top until it is. */
const downTo = (title: string): Action[] => [
  js(`(${shownRow(title)}) || (document.querySelector("main").scrollTop = 0)`),
  ...Array.from({ length: 12 }, () => js(`(${shownRow(title)}) || (document.querySelector("main").scrollTop += 400)`)),
];
/** Scroll a long log from the top, a step at a time, until `found` (code) finds something: rows
 *  far down aren't rendered until they're near view (each step is a frame, so they're drawn). */
export const scrollFor = (found: string): Action[] => [
  js(`document.querySelector("main").scrollTop = 0`),
  ...Array.from({ length: 12 }, () => js(`(${found}) || (document.querySelector("main").scrollTop += 400)`)),
];
/** Select a row however far down the log it is, as row() does. */
export const rowBelow = (title: string): Action[] => [...scrollFor(shownRow(title)), ...row(title)];
/** A thread row's chevron: open or fold it in place. */
export const chevron = (title: string): Action[] => [
  ...upTo(title),
  toThreadsIf(title),
  js(`${rowOf(title)}.querySelector("button").click()`),
];
/** Double-click a thread row's title: go into it. */
export const dblclick = (title: string): Action[] => [
  ...upTo(title),
  toThreadsIf(title),
  js(
    `${rowOf(title)}.querySelector("button[title='Enter to go in']").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`,
  ),
];
