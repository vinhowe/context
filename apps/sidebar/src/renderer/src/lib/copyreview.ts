// Copy review (the user, 2026-11-23): the interface's copy is in Comic Relief until it's said to be
// right. ⌥-click on a line of it opens a note (CopyNote.svelte) to keep it or say what it should say;
// main keeps what's said (main/copy.ts) for Claude to put into the code, and the page shows it at
// once: kept or changed, a line is drawn in sans, and a changed one says the new words. By the
// text itself: a line is a text node of the interface (never what you wrote), matched exactly.
import type { CopySaid } from "$shared/ipc";
import { note } from "./noteopen.svelte";
import { focusRoot } from "./ui.svelte";

const said = new Map<string, CopySaid>();
/** The words shown for what's been said (changed lines' new words too). */
const settled = new Set<string>();

/** What you wrote, and what you type into: not the interface's copy. */
const YOURS = ".prose-entry, .font-body, .cm-editor, input, textarea, .font-plain";

/** The interface's copy: still in Comic Relief, or said already (and said again if you like). */
const isCopy = (el: Element): boolean =>
  !el.closest(YOURS) &&
  (el.closest("[data-copy]") !== null || getComputedStyle(el).fontFamily.includes("Comic Relief"));

/** A line's words, if it's the interface's copy (not what you wrote). */
function lineOf(t: Text): string {
  const el = t.parentElement;
  return el && !el.closest(YOURS) ? (t.nodeValue?.trim() ?? "") : "";
}

/** A line as said: its new words, and drawn in sans; otherwise as it is. */
function show(t: Text): void {
  const key = lineOf(t);
  const el = t.parentElement;
  if (!key || !el) return;
  const to = said.get(key)?.to;
  if (to !== undefined) t.nodeValue = (t.nodeValue ?? "").replace(key, to);
  if (said.has(key) || settled.has(key)) el.dataset.copy = "said";
  else delete el.dataset.copy; // (an element that once held a line said)
}

function walk(root: Node): void {
  if (root instanceof Text) return show(root);
  const it = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = it.nextNode(); n; n = it.nextNode()) if (n instanceof Text) show(n);
}

let watching = false;
/** Lines drawn later are shown as said too (only once something's been said: nothing to do before). */
function watch(): void {
  walk(document.body);
  if (watching) return;
  watching = true;
  new MutationObserver((muts) => {
    for (const m of muts) {
      if (m.type === "characterData" && m.target instanceof Text) show(m.target);
      else m.addedNodes.forEach(walk);
    }
  }).observe(document.body, { subtree: true, childList: true, characterData: true });
}

function take(s: CopySaid): void {
  said.set(s.text, s);
  settled.add(s.to ?? s.text);
}

/** Keep the line as it is, or (`to`) say what it should say. */
export function say(text: string, to?: string): void {
  const s: CopySaid = { text, at: new Date().toISOString(), ...(to === undefined ? {} : { to }) };
  take(s);
  window.sidebar.copySay(s);
  closeNote();
  watch();
}

/** The note closed, the keyboard back on the outline. */
export function closeNote(): void {
  note.open = null;
  focusRoot();
}

/** ⌥-click on a line of the interface's copy: the note about it. */
function onClick(e: MouseEvent): void {
  if (!e.altKey) return;
  const n = document.caretPositionFromPoint(e.clientX, e.clientY)?.offsetNode;
  const text = n instanceof Text ? (n.nodeValue?.trim() ?? "") : "";
  if (!text || !n?.parentElement || !isCopy(n.parentElement)) return;
  e.preventDefault();
  e.stopPropagation();
  note.open = { text, x: e.clientX, y: e.clientY };
}

/** Once, when the page starts: what's been said so far, and ⌥-click. */
export function watchCopy(): void {
  document.addEventListener("click", onClick, true);
  void window.sidebar.copyLoad().then((list) => {
    list.forEach(take);
    if (said.size) watch();
  });
}
