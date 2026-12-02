// Phosphor-derived 2.5D keycap icons (MIT), as inline SVG for pages Context draws over sites (no Svelte there).
const PATHS = {
  "arrow-left": '<path d="M216,128H40" stroke-opacity="0.55"/><path d="M112,56L40,128L112,200"/>',
  "arrow-right": '<path d="M40,128H216" stroke-opacity="0.55"/><path d="M144,56L216,128L144,200"/>',
  "arrow-down": '<path d="M128,40V216" stroke-opacity="0.55"/><path d="M56,144L128,216L200,144"/>',
  "corner-down-left": '<path d="M192,56V152H48" stroke-opacity="0.55"/><path d="M96,104L48,152L96,200"/>',
  "chevron-left": '<path d="M160,208L80,128L160,48"/>',
  "chevron-right": '<path d="M96,48L176,128L96,208"/>',
} as const;

type Name = keyof typeof PATHS;

/** An icon, sized by the text around it. */
export function icon(name: Name): SVGSVGElement {
  const holder = document.createElement("span");
  holder.innerHTML =
    `<svg viewBox="0 0 256 256" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="21.3" ` +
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
