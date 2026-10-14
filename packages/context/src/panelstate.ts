// Which windows have the side panel open (panel.ts stays connected while it's open), for the watched
// sites, which stay covered until it is (gate.ts); opening it, from the cover's button or the toolbar
// icon; and passing it the pages worth a link (sawPage).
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

/** A page worth keeping a link to (content.ts), passed on to the panel in its tab's window, whose
 *  Scrolling pane keeps it (pane/keep.ts). True if it was one. */
export function sawPage(msg: unknown, sender: chrome.runtime.MessageSender): boolean {
  const windowId = sender.tab?.windowId;
  if (!isRecord(msg) || msg.type !== "saw" || windowId === undefined) return false;
  if (typeof msg.url !== "string" || typeof msg.title !== "string") return true;
  chrome.runtime.sendMessage({ type: "saw", url: msg.url, title: msg.title, windowId }).catch(() => undefined);
  return true;
}

/** A page to stash (preflight.ts), passed to the panel in its tab's window, whose Stash pane keeps
 *  it (pane/keep.ts); once it's kept, the tab is closed. Answered whether it was. True if it was one. */
export function stashPage(msg: unknown, sender: chrome.runtime.MessageSender, respond: (v: unknown) => void): boolean {
  const tab = sender.tab;
  if (!isRecord(msg) || msg.type !== "stash" || tab?.id === undefined) return false;
  const { url, title } = msg;
  if (typeof url !== "string" || typeof title !== "string") return false;
  const tabId = tab.id;
  chrome.runtime.sendMessage({ type: "stash", url, title, windowId: tab.windowId }).then(
    (kept: unknown) => {
      respond(kept === true);
      if (kept === true) void chrome.tabs.remove(tabId);
    },
    () => respond(false),
  );
  return true;
}

/** A pre-flight's Back with nowhere to go back to: its tab closes. True if it was that. */
export function closeAsked(msg: unknown, sender: chrome.runtime.MessageSender): boolean {
  const tab = sender.tab?.id;
  if (!isRecord(msg) || msg.type !== "close tab" || tab === undefined) return false;
  void chrome.tabs.remove(tab);
  return true;
}
