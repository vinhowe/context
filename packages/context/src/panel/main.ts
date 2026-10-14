// Context's side panel (Panel.svelte): the threads you'd rather be in than the feed, beside it (the
// watched sites stay covered until it's open: gate.ts). In the sidebar's theme, light or dark as the
// system is; links open in a tab of their own. It tells the service worker it's open, for as long
// as it is.
import { mount } from "svelte";
import "./panel.css";
import { feed } from "./live.svelte";
import Panel from "./Panel.svelte";

const dark = window.matchMedia("(prefers-color-scheme: dark)");
const syncTheme = (): void => void document.documentElement.classList.toggle("dark", dark.matches);
syncTheme();
dark.addEventListener("change", syncTheme);

const at = document.getElementById("panel");
if (at) mount(Panel, { target: at });
feed.start();

// A link in an entry opens in a tab, not in the panel.
document.addEventListener("click", (e) => {
  const a = e.target instanceof Element ? e.target.closest("a[href]") : null;
  if (!(a instanceof HTMLAnchorElement)) return;
  e.preventDefault();
  void chrome.tabs.create({ url: a.href });
});

/** Open, for as long as this page is: the service worker hears when it goes. */
async function sayOpen(): Promise<void> {
  const w = await chrome.windows.getCurrent();
  const port = chrome.runtime.connect({ name: `panel:${String(w.id)}` });
  port.onDisconnect.addListener(() => setTimeout(() => void sayOpen(), 1000)); // (the worker restarted)
}
void sayOpen();
