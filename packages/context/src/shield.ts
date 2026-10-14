// The page hidden while the pointer moves (the user's word): a solid cover over it whenever the
// pointer's moved in the last 2 seconds, so you aim blind and find out where you landed once it
// lifts. Covered, a click lands on the cover and does nothing; lifted, the page is as it was until
// the pointer moves again. A ring at the pointer fills over the 2 seconds. Scrolling doesn't move
// the pointer, so you can scroll and read while still.

/** How long still before the cover lifts, and how far the pointer may drift and be still. */
export const STILL_MS = 2000;
const DRIFT_PX = 4;

/** Whether the pointer moved, a little drift (trackpad jitter) aside. */
export class Drift {
  private anchor = { x: Number.NaN, y: Number.NaN };

  /** The pointer's at (x, y): true if that's a move. */
  moved(x: number, y: number): boolean {
    if (Math.hypot(x - this.anchor.x, y - this.anchor.y) <= DRIFT_PX) return false;
    this.anchor = { x, y };
    return true;
  }
}

const CSS = `:host{all:initial}
.cover{position:fixed;inset:0;z-index:2147483644;background:rgb(96 84 18);cursor:default}
.cover.lifted{display:none}
svg{position:fixed;left:0;top:0;width:34px;height:34px;margin:-17px 0 0 -17px;z-index:2147483647;pointer-events:none;
transform:translate(var(--x),var(--y))}
circle{fill:none;stroke-width:4}
.track{stroke:rgb(30 24 4/.5)}
.fill{stroke:rgb(173 178 52);stroke-dasharray:88;stroke-dashoffset:88;transform:rotate(-90deg);transform-origin:17px 17px}
svg.go .fill{animation:fill ${String(STILL_MS)}ms linear forwards}
svg.done{display:none}
@keyframes fill{to{stroke-dashoffset:0}}`;

function ringSvg(): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 34 34");
  for (const k of ["track", "fill"]) {
    const c = document.createElementNS(ns, "circle");
    for (const [a, v] of [
      ["class", k],
      ["cx", "17"],
      ["cy", "17"],
      ["r", "14"],
    ])
      c.setAttribute(a ?? "", v ?? "");
    svg.append(c);
  }
  return svg;
}

/** The cover, until `signal` aborts (the extension's gone); returns its removal. */
export function shield(signal: AbortSignal): () => void {
  const host = document.createElement("context-shield");
  const root = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = CSS;
  const cover = document.createElement("div");
  cover.className = "cover";
  const ring = ringSvg();
  root.append(style, cover, ring);
  document.documentElement.append(host);
  const drift = new Drift();
  let lift: ReturnType<typeof setTimeout> | undefined;
  const hide = (): void => {
    cover.classList.remove("lifted");
    ring.classList.remove("go", "done");
    void ring.getBoundingClientRect(); // (so the fill starts over)
    ring.classList.add("go");
    clearTimeout(lift);
    lift = setTimeout(() => {
      cover.classList.add("lifted");
      ring.classList.add("done");
    }, STILL_MS);
  };
  addEventListener(
    "pointermove",
    (e) => {
      ring.style.setProperty("--x", `${String(e.clientX)}px`);
      ring.style.setProperty("--y", `${String(e.clientY)}px`);
      if (drift.moved(e.clientX, e.clientY)) hide();
    },
    { capture: true, passive: true, signal },
  );
  hide();
  return () => {
    clearTimeout(lift);
    host.remove();
  };
}
