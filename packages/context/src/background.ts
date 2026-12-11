// Context's MV3 service worker: routes Stash/Scrolling writes and off-ramp ranking directly to
// the local threads hub over HTTP (hub.ts), manages tab open/close requests, opens Settings on
// toolbar click, and auto-reloads when a redeploy lands.
import { flushOutbox, flushSitting, handleRankMsg, keepPage } from "./hub";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const RANK_TYPES = new Set(["pair?", "top?", "pick", "sitting over"]);
const CONTENT_SCRIPTS = chrome.runtime.getManifest().content_scripts ?? [];

let startedBuild: Promise<string | null> | null = null;

async function readBuildStamp(): Promise<string | null> {
  try {
    return await (await fetch(chrome.runtime.getURL("build.txt"), { cache: "no-store" })).text();
  } catch {
    return null;
  }
}

async function reloadIfRebuilt(): Promise<void> {
  startedBuild ??= readBuildStamp();
  const [was, now] = [await startedBuild, await readBuildStamp()];
  if (was !== null && now !== null && now !== was) chrome.runtime.reload();
}

async function intoOpenTabs(): Promise<void> {
  for (const c of CONTENT_SCRIPTS) {
    if (!c.matches?.length || !c.js?.length) continue;
    for (const t of await chrome.tabs.query({ url: c.matches })) {
      if (t.id === undefined) continue;
      await chrome.scripting.executeScript({ target: { tabId: t.id }, files: c.js }).catch(() => undefined);
    }
  }
}

function handleTabMsg(msg: Record<string, unknown>, tab: chrome.tabs.Tab | undefined): boolean {
  if (tab?.id === undefined) return false;
  if (msg.type === "close tab") {
    void chrome.tabs.remove(tab.id);
    return true;
  }
  if (msg.type === "open tab" && typeof msg.url === "string" && /^https?:\/\//.test(msg.url)) {
    void chrome.tabs.create({ url: msg.url, active: false, index: tab.index + 1, windowId: tab.windowId });
    return true;
  }
  return false;
}

function handleKeepMsg(
  msg: Record<string, unknown>,
  tab: chrome.tabs.Tab | undefined,
  respond: (v: unknown) => void,
): boolean {
  if ((msg.type !== "saw" && msg.type !== "stash") || typeof msg.url !== "string" || typeof msg.title !== "string") {
    return false;
  }
  const kind = msg.type === "saw" ? "scrolling" : "stash";
  const closeTabId = msg.type === "stash" && msg.stay !== true ? tab?.id : undefined;
  void keepPage(kind, msg.url, msg.title, msg.said).then(
    (ok) => {
      respond(ok);
      if (ok && closeTabId !== undefined) void chrome.tabs.remove(closeTabId);
    },
    () => respond(false),
  );
  return true;
}

chrome.action.onClicked.addListener(() => {
  void chrome.runtime.openOptionsPage();
});

chrome.runtime.onMessage.addListener((msg: unknown, sender, respond) => {
  if (!isRecord(msg) || typeof msg.type !== "string") return false;
  if (handleTabMsg(msg, sender.tab)) return false;
  if (handleKeepMsg(msg, sender.tab, respond)) return true;
  if (RANK_TYPES.has(msg.type)) {
    void handleRankMsg(msg).then(respond, () => respond(null));
    return true;
  }
  return false;
});

void chrome.alarms.create("send", { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(() => {
  void flushSitting().then(() => flushOutbox());
  void reloadIfRebuilt();
});
void reloadIfRebuilt();
chrome.runtime.onInstalled.addListener(() => {
  void chrome.storage.local.remove(["queue", "today"]);
  void intoOpenTabs();
});
