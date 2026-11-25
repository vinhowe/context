// What the card is printed on, as it looks: coated board under a laminate, so no fibre or grain
// shows; only the faint, soft unevenness of a printed solid, the ink laid a little thicker here
// and thinner there, a millimetre or so across. Drawn once a page as textures that tile without a
// seam (random values on a coarse grid, wrapped, smoothed), as CSS custom properties on the row of
// cards: --paper multiplied onto the text box, --print overlaid on the plates (holocss.ts).

const SIZE = 256;
const CELLS = 24;

/** A smooth unevenness that tiles: random values on a coarse grid, wrapped, blended between. */
function mottle(mid: number, spread: number): string {
  const cv = document.createElement("canvas");
  cv.width = cv.height = SIZE;
  const g = cv.getContext("2d");
  if (!g) return "none";
  const grid = Array.from({ length: CELLS * CELLS }, () => Math.random() * 2 - 1);
  const at = (x: number, y: number): number => grid[((y + CELLS) % CELLS) * CELLS + ((x + CELLS) % CELLS)] ?? 0;
  const ease = (t: number): number => t * t * (3 - 2 * t);
  const img = g.createImageData(SIZE, SIZE);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const gx = (x / SIZE) * CELLS;
      const gy = (y / SIZE) * CELLS;
      const ix = Math.floor(gx);
      const iy = Math.floor(gy);
      const fx = ease(gx - ix);
      const fy = ease(gy - iy);
      const top = at(ix, iy) + (at(ix + 1, iy) - at(ix, iy)) * fx;
      const bottom = at(ix, iy + 1) + (at(ix + 1, iy + 1) - at(ix, iy + 1)) * fx;
      const v = mid + (top + (bottom - top) * fy) * spread;
      img.data.set([v, v, v, 255], (y * SIZE + x) * 4);
    }
  }
  g.putImageData(img, 0, 0);
  return `url(${cv.toDataURL("image/png")})`;
}

let made: { paper: string; print: string } | undefined;

/** The textures, set on `on` as --paper and --print (drawn the first time). */
export function printOn(on: HTMLElement): void {
  made ??= { paper: mottle(250, 4), print: mottle(128, 6) };
  on.style.setProperty("--paper", made.paper);
  on.style.setProperty("--print", made.print);
}
