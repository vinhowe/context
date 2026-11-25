// Context's side panel (panel.html): four panes, each the sidebar's own parts held on one place
// (pane/main.svelte.ts): the "reading", "scrolling" and "stash" threads, and every pin. The watched
// sites stay covered until it's open (gate.ts): this page tells the service worker it's open, for
// as long as it is. And it hands the keyboard between the panes (below).
async function sayOpen(): Promise<void> {
  const w = await chrome.windows.getCurrent();
  const port = chrome.runtime.connect({ name: `panel:${String(w.id)}` });
  port.onDisconnect.addListener(() => setTimeout(() => void sayOpen(), 1000)); // (the worker restarted)
}
void sayOpen();

// The panes as one list (pane/cross.ts): a pane that runs off its end, or asks for the panel's
// top or bottom, is answered by handing the keyboard to the pane it goes to.
const panes = [...document.querySelectorAll("iframe")];
type Dir = "down" | "up";

function hand(to: HTMLIFrameElement | undefined, dir: Dir): void {
  if (!to?.contentWindow) return;
  to.contentWindow.focus();
  to.contentWindow.postMessage({ type: "select", dir }, location.origin);
}

/** A pane's word: which pane, what it asks ("cross" on, or to the panel's "end"), which way. */
function heard(e: MessageEvent<unknown>): { from: number; type: unknown; dir: Dir } | null {
  const msg = e.data;
  const from = panes.findIndex((f) => f.contentWindow === e.source);
  if (e.origin !== location.origin || from < 0 || typeof msg !== "object" || msg === null) return null;
  if (!("type" in msg) || !("dir" in msg)) return null;
  return { from, type: msg.type, dir: msg.dir === "up" ? "up" : "down" };
}

addEventListener("message", (e: MessageEvent<unknown>) => {
  const h = heard(e);
  if (h?.type === "cross") hand(panes[h.dir === "down" ? h.from + 1 : h.from - 1], h.dir);
  if (h?.type === "end") hand(h.dir === "up" ? panes[0] : panes.at(-1), h.dir === "up" ? "down" : "up");
});

export {};
