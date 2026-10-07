// Kept warm: main asks every few seconds (index.ts), and the page goes over what a key will need,
// its layout and text, the log's entries and a frame drawn, so macOS, short of memory, doesn't
// swap it out between uses. Swapped out, the first key took 100–700ms to come back; warm, the same
// work is under a millisecond.
import { store } from "./store.svelte";

let pixel: HTMLElement | null = null;

/** One invisible pixel, redrawn each time: a frame goes through drawing and compositing. */
function pixelOf(): HTMLElement {
  if (pixel) return pixel;
  pixel = document.createElement("div");
  pixel.setAttribute("aria-hidden", "true");
  pixel.style.cssText = "position:fixed;left:0;bottom:0;width:1px;height:1px;pointer-events:none;opacity:0.01";
  document.body.append(pixel);
  return pixel;
}

export function warmUp(): void {
  let n = document.body.innerText.length; // layout, and every text node
  for (const e of store.model.entries.values()) n += e.filings.size;
  pixelOf().style.background = n % 2 ? "red" : "blue";
  pixelOf().style.opacity = pixelOf().style.opacity === "0.01" ? "0.02" : "0.01";
}
