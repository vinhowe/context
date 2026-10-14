// Lucide's icons (lucide.dev, ISC), as their SVG, for the pages Context draws over sites (no
// Svelte there): the user's rule is Lucide, never unicode symbols.
const PATHS = {
  "arrow-left": '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
  "arrow-right": '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
  "arrow-down": '<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>',
  "corner-down-left": '<polyline points="9 10 4 15 9 20"/><path d="M20 4v7a4 4 0 0 1-4 4H4"/>',
  "chevron-left": '<path d="m15 18-6-6 6-6"/>',
  "chevron-right": '<path d="m9 18 6-6-6-6"/>',
} as const;

type Name = keyof typeof PATHS;

/** An icon, sized by the text around it. */
export function icon(name: Name): SVGSVGElement {
  const holder = document.createElement("span");
  holder.innerHTML =
    `<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" ` +
    `stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-0.125em">${PATHS[name]}</svg>`;
  const svg = holder.firstElementChild;
  if (!(svg instanceof SVGSVGElement)) throw new Error("not an svg");
  return svg;
}

const isName = (s: string): s is Name => s in PATHS;

/** Keys as the cover says them: icons (by name) and words, side by side. */
export function keys(...parts: string[]): HTMLElement {
  const k = document.createElement("kbd");
  for (const p of parts) k.append(isName(p) ? icon(p) : document.createTextNode(p));
  return k;
}
