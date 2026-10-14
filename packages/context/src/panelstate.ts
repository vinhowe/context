// Which windows have the side panel open (panel/main.ts stays connected while it's open), for the
// watched sites, which stay covered until it is (gate.ts); and opening it, from the cover's button
// or the toolbar icon.
const open = new Set<number>();

chrome.runtime.onConnect.addListener((port) => {
  const m = /^panel:(\d+)$/.exec(port.name);
  if (!m) return;
  const w = Number(m[1]);
  open.add(w);
  port.onDisconnect.addListener(() => open.delete(w));
});

void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/** A page asking whether the panel's open in its window, or to open it. True if it was one of these. */
export function panelAsked(msg: unknown, sender: chrome.runtime.MessageSender, respond: (v: unknown) => void): boolean {
  const w = sender.tab?.windowId;
  if (!isRecord(msg) || w === undefined) return false;
  if (msg.type === "panel?") {
    respond(open.has(w));
    return true;
  }
  if (msg.type === "open panel") {
    chrome.sidePanel.open({ windowId: w }).then(
      () => respond(true),
      () => respond(false),
    );
    return true;
  }
  return false;
}
