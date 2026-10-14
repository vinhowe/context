// Context's side panel (panel.html): four panes, each the sidebar's own parts held on one place
// (pane/main.svelte.ts): the "reading", "scrolling" and "stash" threads, and every pin. The watched
// sites stay covered until it's open (gate.ts): this page tells the service worker it's open, for
// as long as it is.
async function sayOpen(): Promise<void> {
  const w = await chrome.windows.getCurrent();
  const port = chrome.runtime.connect({ name: `panel:${String(w.id)}` });
  port.onDisconnect.addListener(() => setTimeout(() => void sayOpen(), 1000)); // (the worker restarted)
}
void sayOpen();
