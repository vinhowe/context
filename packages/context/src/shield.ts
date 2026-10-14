// The page hidden while the pointer moves (the user's word): a cover, over the fried page and its
// colors (overlay.ts), plain black, or white in a light system theme, whose opacity is how much
// the pointer's been moving lately. Each bit of motion adds to it and it fades on its own, so a
// nudge is a faint veil, a sweep across the screen covers the page, and held still it melts away
// over about 2 seconds rather than snapping (you aim half blind, and can be wrong about where you
// landed). Clicks land on the cover, and do nothing, until it's nearly clear. Scrolling doesn't move
// the pointer, so you can scroll and read while still.

/** This much motion (px) covers the page entirely. */
const FULL_PX = 250;
/** How fast it fades (ms): from covered to nearly clear in about 2 seconds still. */
const FADE_MS = 650;
/** Under this, it's clear enough to click through. */
const CLICKABLE = 0.08;

/** How much the pointer's been moving lately, from 0 to 1. */
export class Agitation {
  private level = 0;
  private at = 0;

  /** The pointer moved `px` at `now`. */
  move(px: number, now: number): void {
    this.level = Math.min(1, this.now(now) + px / FULL_PX);
    this.at = now;
  }

  /** How much at `now`, faded since the last move. */
  now(now: number): number {
    return this.level * Math.exp(-(now - this.at) / FADE_MS);
  }
}

const CSS = `:host{all:initial}
.cover{position:fixed;inset:0;z-index:2147483646;background:#fff;cursor:default;opacity:0;pointer-events:none}
@media (prefers-color-scheme:dark){.cover{background:#000}}
.cover.blocks{pointer-events:auto}`;

/** The cover, until `signal` aborts (the extension's gone); returns its removal. */
export function shield(signal: AbortSignal): () => void {
  const host = document.createElement("context-shield");
  const root = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = CSS;
  const cover = document.createElement("div");
  cover.className = "cover";
  root.append(style, cover);
  document.documentElement.append(host);
  const agitation = new Agitation();
  let last: { x: number; y: number } | null = null;
  let frame = 0;
  const draw = (): void => {
    const a = agitation.now(performance.now());
    cover.style.opacity = String(a);
    cover.classList.toggle("blocks", a >= CLICKABLE);
    frame = a > 0.002 ? requestAnimationFrame(draw) : 0; // (until it's gone)
  };
  addEventListener(
    "pointermove",
    (e) => {
      const px = last ? Math.hypot(e.clientX - last.x, e.clientY - last.y) : 0;
      last = { x: e.clientX, y: e.clientY };
      agitation.move(px, performance.now());
      if (!frame) frame = requestAnimationFrame(draw);
    },
    { capture: true, passive: true, signal },
  );
  return () => {
    cancelAnimationFrame(frame);
    host.remove();
  };
}
