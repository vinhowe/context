// The panel's panes as one list, for the keys that move through it: j on a pane's last row goes on
// to the first row of the pane below, k on its first row to the last of the pane above; gg and G
// do what they do in the pane, then go on to the top of the first pane and the bottom of the last.
// A pane with nothing in it is passed over. The panel (panel.ts) hands the keyboard between them;
// keys typed into the entry box or an edit, or under an overlay, stay the pane's.
import { isRow } from "$lib/lines";
import { outline } from "$lib/selection.svelte";
import { focusRoot, ui } from "$lib/ui.svelte";

type Dir = "down" | "up";

const toPanel = (msg: object): void => {
  parent.postMessage(msg, location.origin);
};

const rowKeys = (): string[] => outline.rows.filter(isRow).map((r) => r.key);

/** Typed into the entry box, an edit or a field. */
function typing(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return !!target.closest(".cm-editor") || target.tagName === "INPUT" || target.tagName === "TEXTAREA";
}

/** The keys of the pane's own, not crossing: typing, editing, an overlay, a modifier held. */
function theirs(e: KeyboardEvent): boolean {
  const held = e.metaKey || e.ctrlKey || e.altKey;
  return typing(e.target) || ui.editing !== null || ui.overlay !== null || held;
}

/** Before the pane's own keys: true if this one crossed to another pane (the pane's do nothing). */
export function crossed(e: KeyboardEvent): boolean {
  if (theirs(e) || ui.pending !== "") return false;
  const keys = rowKeys();
  const at = outline.selectedKey === null ? -1 : keys.indexOf(outline.selectedKey);
  if (e.key === "j" && keys.length && at === keys.length - 1) return go("down");
  if (e.key === "k" && keys.length && at === 0) return go("up");
  return false;
}

function go(dir: Dir): true {
  toPanel({ type: "cross", dir });
  return true;
}

/** After the pane's own keys: gg and G go on to the panel's ends. */
export function afterKeys(e: KeyboardEvent, pending: string): void {
  if (theirs(e)) return;
  if (e.key === "g" && pending === "g") toPanel({ type: "end", dir: "up" });
  if (e.key === "G" && pending === "") toPanel({ type: "end", dir: "down" });
}

/** The panel handing this pane the keyboard: its first row (coming down) or its last (coming up);
 *  with none, on to the next pane. */
/** The panel's word to take the keyboard, and which way it came. */
function handed(e: MessageEvent<unknown>): Dir | null {
  const msg = e.data;
  if (e.origin !== location.origin || typeof msg !== "object" || msg === null) return null;
  if (!("type" in msg) || msg.type !== "select" || !("dir" in msg)) return null;
  return msg.dir === "up" ? "up" : "down";
}

export function takeKeyboard(): void {
  addEventListener("message", (e: MessageEvent<unknown>) => {
    const dir = handed(e);
    if (!dir) return;
    const keys = rowKeys();
    if (!keys.length) {
      toPanel({ type: "cross", dir });
      return;
    }
    outline.selectedKey = (dir === "down" ? keys[0] : keys.at(-1)) ?? null;
    window.focus();
    focusRoot();
  });
}
