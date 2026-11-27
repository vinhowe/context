import { getPairingTokenFromUrl, stripPairingTokenFromUrl } from "@t3tools/shared/remote";

import { desktopBridge } from "./desktop";

/**
 * Trades a pairing token in the URL (the link the server prints) for a session cookie, then
 * removes the token from the address bar. Without a token the existing cookie is used.
 */
export async function pairFromUrl(): Promise<void> {
  const url = new URL(window.location.href);
  const credential = getPairingTokenFromUrl(url);
  // Inside the desktop app the bridge's token authorizes; there is nothing to pair.
  if (credential === null || desktopBridge) return;
  const response = await fetch("/api/auth/browser-session", {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ credential }),
  });
  if (!response.ok) {
    throw new Error(`Pairing failed (${response.status}): ${await response.text()}`);
  }
  window.history.replaceState(null, "", stripPairingTokenFromUrl(url).toString());
}
