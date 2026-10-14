// An unpacked extension doesn't notice new files: Chrome runs what it loaded until it's reloaded by
// hand. So the service worker checks build.txt (vite.config.ts writes it) each minute against the
// one it started with, and reloads itself when a redeploy changed it; once it's back, it puts the
// content script into the watched tabs already open (theirs stopped quietly: content.ts), so they
// count and show the pill without a reload of their own.
const SCRIPTS = chrome.runtime.getManifest().content_scripts ?? [];

async function built(): Promise<string | null> {
  try {
    return await (await fetch(chrome.runtime.getURL("build.txt"), { cache: "no-store" })).text();
  } catch {
    return null;
  }
}

let started: Promise<string | null> | null = null;

/** Reload if the files are newer than what's running. */
export async function reloadIfRebuilt(): Promise<void> {
  started ??= built();
  const [was, now] = [await started, await built()];
  if (was !== null && now !== null && now !== was) chrome.runtime.reload();
}

/** Each content script into the tabs already open that it's for (just installed, or reloaded). */
export async function intoOpenTabs(): Promise<void> {
  for (const c of SCRIPTS) {
    if (!c.matches?.length || !c.js?.length) continue;
    for (const t of await chrome.tabs.query({ url: c.matches })) {
      if (t.id === undefined) continue;
      await chrome.scripting.executeScript({ target: { tabId: t.id }, files: c.js }).catch(() => undefined);
    }
  }
}
