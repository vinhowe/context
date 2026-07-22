// Injects the gate iframe when the background says this host is gated with no open
// episode. Stays dumb: all server talk lives in the service worker; the overlay UI lives
// in gate.html (extension origin, so page CSS/scripts can't touch it).

(async () => {
  let res = null;
  try {
    res = await chrome.runtime.sendMessage({ type: "gate.check", host: location.hostname });
  } catch {
    return; // extension reloading etc — degrade open
  }
  if (!res?.gate) return;

  const iframe = document.createElement("iframe");
  iframe.src = chrome.runtime.getURL("gate.html") + "?gate=" + encodeURIComponent(res.gate);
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

  window.addEventListener("message", (e) => {
    if (e.data?.type === "threshold.done") iframe.remove();
  });
})();
