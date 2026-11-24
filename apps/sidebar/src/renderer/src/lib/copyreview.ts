// Copy review (the user, 2026-11-23): the interface's copy is in Comic Relief until it's said to be
// right. ⌥-click on a line of it opens a note (CopyNote.svelte) to keep it or say what it should say;
// main keeps what's said (main/copy.ts) for Claude to put into the code, and the page shows it at
// once: kept or changed, a line is drawn in sans, and a changed one says the new words. By the
// text itself: a line is a text node of the interface (never what you wrote), matched exactly.
// Once Claude has put it into the code, a kept line says so there: `data-copy="kept"`.
import type { CopySaid } from "$shared/ipc";
import { note } from "./noteopen.svelte";
import { focusRoot } from "./ui.svelte";

const said = new Map<string, CopySaid>();
/** The words shown for what's been said (changed lines' new words too). */
const settled = new Set<string>();

/** What you wrote, and what you type into: not the interface's copy. */
const YOURS = ".prose-entry, .font-body, .cm-editor, input, textarea, .font-plain";

/** An empty editor's placeholder: the interface's copy, though it sits in what you type into. */
const PLACEHOLDER = ".cm-placeholder";
const yours = (el: Element): boolean => !el.closest(PLACEHOLDER) && el.closest(YOURS) !== null;

/** The interface's copy: still in Comic Relief, or said already (and said again if you like). */
const isCopy = (el: Element): boolean =>
  !yours(el) && (el.closest("[data-copy]") !== null || getComputedStyle(el).fontFamily.includes("Comic Relief"));

/** A line's words, if it's the interface's copy (not what you wrote). */
function lineOf(t: Text): string {
  const el = t.parentElement;
  return el && !yours(el) ? (t.nodeValue?.trim() ?? "") : "";
}

/** A line as said: its new words, and drawn in sans; otherwise as it is. */
function show(t: Text): void {
  const key = lineOf(t);
  const el = t.parentElement;
  if (!key || !el) return;
  const to = said.get(key)?.to;
  if (to !== undefined) t.nodeValue = (t.nodeValue ?? "").replace(key, to);
  if (said.has(key) || settled.has(key)) el.dataset.copy = "said";
  else if (el.dataset.copy === "said") delete el.dataset.copy; // (one that once held a line said)
}

/** A box's placeholder, the same way (an attribute, not a line of text). */
function showBox(i: HTMLInputElement): void {
  const key = i.placeholder.trim();
  if (!key) return;
  const to = said.get(key)?.to;
  if (to !== undefined) i.placeholder = to;
  if (said.has(key) || settled.has(key)) i.dataset.copy = "said";
  else if (i.dataset.copy === "said") delete i.dataset.copy;
}

function walk(root: Node): void {
  if (root instanceof Text) return show(root);
  if (root instanceof HTMLInputElement) showBox(root);
  if (root instanceof Element) root.querySelectorAll("input").forEach(showBox);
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
      else if (m.type === "attributes" && m.target instanceof HTMLInputElement) showBox(m.target);
      else m.addedNodes.forEach(walk);
    }
  }).observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributeFilter: ["placeholder"],
  });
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

/** An empty box's placeholder, if that's what's at the point. */
function placeholderIn(hit: Element): string | undefined {
  if (hit instanceof HTMLInputElement) return hit.value ? "" : hit.placeholder.trim();
  return hit.closest(".cm-editor")?.querySelector(PLACEHOLDER)?.textContent.trim();
}

/** The line of copy at a point, only in what's under the pointer (the nearest text elsewhere
 *  isn't it). */
function lineAt(hit: Element, x: number, y: number): string {
  const n = document.caretPositionFromPoint(x, y)?.offsetNode;
  if (!(n instanceof Text) || !hit.contains(n) || !n.parentElement) return "";
  return isCopy(n.parentElement) ? (n.nodeValue?.trim() ?? "") : "";
}

/** The interface's words at a point: an empty box's placeholder, or a line of copy. */
function copyAt(x: number, y: number): string {
  const hit = document.elementFromPoint(x, y);
  return hit ? (placeholderIn(hit) ?? lineAt(hit, x, y)) : "";
}

/** ⌥-click on a line of the interface's copy: the note about it. */
function onClick(e: MouseEvent): void {
  if (!e.altKey) return;
  const text = copyAt(e.clientX, e.clientY);
  if (!text) return;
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
