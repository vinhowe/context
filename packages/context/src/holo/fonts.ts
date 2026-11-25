// The cards' typefaces, carried in the extension and handed to the page by their bytes (a page's
// rules may refuse fonts fetched from elsewhere, never ones it's given): Fraunces for a card's
// name, Crimson Pro for its words, Barlow Semi Condensed for its labels. Under names of their own,
// so nothing of the page's is touched. Added once, the first time a card is shown.
import fraunces800 from "@fontsource/fraunces/files/fraunces-latin-800-normal.woff2?base64";
import crimson400 from "@fontsource/crimson-pro/files/crimson-pro-latin-400-normal.woff2?base64";
import barlow500 from "@fontsource/barlow-semi-condensed/files/barlow-semi-condensed-latin-500-normal.woff2?base64";
import barlow600 from "@fontsource/barlow-semi-condensed/files/barlow-semi-condensed-latin-600-normal.woff2?base64";

export const DISPLAY = "Context Fraunces";
export const TEXT = "Context Crimson";
export const LABEL = "Context Barlow";

const FACES: [string, string, string][] = [
  [DISPLAY, "800", fraunces800],
  [TEXT, "400", crimson400],
  [LABEL, "500", barlow500],
  [LABEL, "600", barlow600],
];

/** Bytes from their base64. */
function bytes(b64: string): ArrayBuffer {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out.buffer;
}

let added = false;

/** The faces, added to the page (once); resolves when they're in. */
export function loadFonts(): Promise<unknown> {
  if (added) return document.fonts.ready;
  added = true;
  return Promise.all(
    FACES.map(([family, weight, url]) => {
      const face = new FontFace(family, bytes(url), { weight });
      document.fonts.add(face);
      return face.load().catch(() => null);
    }),
  );
}
