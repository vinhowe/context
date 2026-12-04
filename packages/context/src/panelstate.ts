// Which windows have the side panel open (panel.ts stays connected while it's open), for the watched
// sites, which stay covered until it is (gate.ts); opening it, from the cover's button or the toolbar
// icon; and passing it the pages worth a link (sawPage).
import { HUB_HTTP_URL } from "./config";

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

/** What a page said of the post you kept (said.ts), handed to the hub's preview of it: it can't
 *  fetch X or Instagram itself. Nothing said: nothing sent. */
function tellHub(url: string, title: string, said: unknown): void {
  if (!isRecord(said) || (typeof said.description !== "string" && typeof said.image !== "string")) return;
  const body = { url, title, description: said.description, image: said.image };
  fetch(`${HUB_HTTP_URL}/preview`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).catch(() => undefined);
}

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
  tellHub(msg.url, msg.title, msg.said);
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
  tellHub(url, title, msg.said);
  const stay = msg.stay === true; // (a link stashed from Hacker News: the tab is HN, and stays)
  chrome.runtime.sendMessage({ type: "stash", url, title, windowId: tab.windowId }).then(
    (kept: unknown) => {
      respond(kept === true);
      if (kept === true && !stay) void chrome.tabs.remove(tabId);
    },
    () => respond(false),
  );
  return true;
}

/** A pre-flight's Back with nowhere to go back to: its tab closes; or a link let through for a
 *  new tab (hnlinks.ts: a page can't open one thirty seconds after the click), opened beside it. True
 *  if it was one of these. */
export function tabAsked(msg: unknown, sender: chrome.runtime.MessageSender): boolean {
  const tab = sender.tab;
  if (!isRecord(msg) || tab?.id === undefined) return false;
  if (msg.type === "close tab") void chrome.tabs.remove(tab.id);
  else if (msg.type === "open tab" && typeof msg.url === "string" && /^https?:\/\//.test(msg.url)) {
    void chrome.tabs.create({ url: msg.url, active: false, index: tab.index + 1, windowId: tab.windowId });
  } else return false;
  return true;
}

/** The off-ramp's asks (offramp.ts: the next pair, a page of the top, a choice, the sitting's end), passed to the
 *  panel in its tab's window, whose Reading pane answers (pane/rank.ts). True if it was one. */
export function rankAsked(msg: unknown, sender: chrome.runtime.MessageSender, respond: (v: unknown) => void): boolean {
  const windowId = sender.tab?.windowId;
  if (
    !isRecord(msg) ||
    windowId === undefined ||
    !["pair?", "top?", "pick", "sitting over"].includes(String(msg.type))
  ) {
    return false;
  }
  chrome.runtime.sendMessage({ ...msg, windowId }).then(respond, () => respond(null));
  return true;
}
