// Injects the gate iframe: at page load when the background says this host is gated with
// no open episode, and on demand when the background sends a check-in (a committed time
// bound expired). Runs on every page (gates are playbook-driven — which hosts are gated
// is decided by gates/playbook.md via the server, not by this manifest); on ungated hosts
// it costs one message round-trip and exits. All server talk lives in the service worker;
// the overlay UI lives in gate.html (extension origin, so page CSS/scripts can't touch it).

let iframe = null;

function inject(query) {
  if (iframe) return; // one gate at a time
  iframe = document.createElement("iframe");
  iframe.src = chrome.runtime.getURL("gate.html") + query;
  Object.assign(iframe.style, {
    position: "fixed",
    inset: "0",
    width: "100vw",
    height: "100vh",
    border: "0",
    zIndex: "2147483647",
    background: "transparent",
  });
  const attach = () => (document.body ?? document.documentElement).appendChild(iframe);
  if (document.body) attach();
  else document.addEventListener("DOMContentLoaded", attach, { once: true });
}

window.addEventListener("message", (e) => {
  if (e.data?.type === "threshold.done" && iframe) {
    iframe.remove();
    iframe = null;
  }
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "gate.inject") inject(msg.query);
});

(async () => {
  let res = null;
  try {
    res = await chrome.runtime.sendMessage({ type: "gate.check", host: location.hostname });
  } catch {
    return; // extension reloading etc — degrade open
  }
  if (res?.gate) inject("?gate=" + encodeURIComponent(res.gate));
})();
