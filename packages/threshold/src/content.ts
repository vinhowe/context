// Injects the gate iframe: at page load when the background says this host is gated with
// no open episode, and on demand when the background sends a check-in (a committed time
// bound expired). Runs on every page (gates are playbook-driven — which hosts are gated
// is decided by gates/playbook.md via the server, not by this manifest); on ungated hosts
// it costs one message round-trip and exits. All server talk lives in the service worker;
// the overlay UI lives in gate.html (extension origin, so page CSS/scripts can't touch it).
//
// Built as a classic script (no imports at runtime): content scripts can't be modules.
import type { InjectMessage, Message } from "./messages";

let iframe: HTMLIFrameElement | null = null;
/** No <body> yet at document_start (this script's run_at), though lib.dom types it as always there. */
const pageBody = (): HTMLElement | null => document.body;

function inject(query: string): void {
  if (iframe) return; // one gate at a time
  const frame = document.createElement("iframe");
  iframe = frame;
  frame.src = chrome.runtime.getURL("gate.html") + query;
  Object.assign(frame.style, {
    position: "fixed",
    inset: "0",
    width: "100vw",
    height: "100vh",
    border: "0",
    zIndex: "2147483647",
    background: "transparent",
  });
  const attach = () => (pageBody() ?? document.documentElement).appendChild(frame);
  if (pageBody()) attach();
  else document.addEventListener("DOMContentLoaded", attach, { once: true });
}

window.addEventListener("message", (e: MessageEvent<{ type?: string } | null>) => {
  if (e.data?.type === "threshold.done" && iframe) {
    iframe.remove();
    iframe = null;
  }
});

chrome.runtime.onMessage.addListener((msg: InjectMessage | undefined) => {
  if (msg?.type === "gate.inject") inject(msg.query);
});

async function check(): Promise<void> {
  const ask: Message = { type: "gate.check", host: location.hostname };
  let res: { gate: string | null } | null;
  try {
    res = await chrome.runtime.sendMessage(ask);
  } catch {
    return; // extension reloading etc — degrade open
  }
  if (res?.gate) inject("?gate=" + encodeURIComponent(res.gate));
}
void check();
