// Pictures in a pane: the hub keeps them (PUT and GET /assets/<sha256>.<ext>, as the Mac's sidebar
// syncs its own there). A picture pasted or dropped into an editor is stored there, named by what
// it holds; a picture in an entry (`![](asset:<name>)`, which the sidebar's md.ts draws as
// `asset://<name>`, the Mac's own scheme) is drawn from there.

import { HUB_HTTP_URL } from "../config";

const HUB = HUB_HTTP_URL;
/** The most a picture pasted may be (bytes), as on the Mac. */
const MAX = 25 * 1024 * 1024;

const hex = (buf: ArrayBuffer): string => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

/** A picture stored on the hub: its name there, or null if it couldn't be kept. */
export async function storeAsset(bytes: Uint8Array, ext: string): Promise<string | null> {
  if (!/^[a-z0-9]{1,8}$/.test(ext) || bytes.length > MAX) return null;
  const body = new Uint8Array(bytes);
  const name = `${hex(await crypto.subtle.digest("SHA-256", body))}.${ext}`;
  try {
    const res = await fetch(`${HUB}/assets/${name}`, { method: "PUT", body });
    return res.ok ? name : null;
  } catch {
    return null;
  }
}

/** The hub's address for a picture the page refers to by the Mac's scheme (else as it is). */
const fromHub = (src: string): string =>
  src.startsWith("asset://") ? `${HUB}/assets/${encodeURIComponent(src.slice("asset://".length))}` : src;

/** Pictures drawn with the Mac's scheme, drawn from the hub instead, as they come. */
export function drawAssetsFromHub(): void {
  const fix = (root: ParentNode): void => {
    for (const img of root.querySelectorAll<HTMLImageElement>('img[src^="asset://"]')) img.src = fromHub(img.src);
  };
  new MutationObserver((changes) => {
    for (const c of changes) {
      if (c.target instanceof HTMLImageElement && c.target.src.startsWith("asset://"))
        c.target.src = fromHub(c.target.src);
      for (const n of c.addedNodes) if (n instanceof Element) fix(n.parentNode ?? n);
    }
  }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["src"] });
  fix(document);
}
