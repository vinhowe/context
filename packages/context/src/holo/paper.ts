// What the card is printed on, drawn once a page as textures that tile without a seam: the text
// box's paper (a grain and short fibres, light and dark, multiplied onto its colour) and the
// plates' print (the fine mottle of ink laid down by a press, overlaid). As CSS custom properties
// on the row of cards (holocss.ts uses them).

const SIZE = 256;

function canvas(): [HTMLCanvasElement, CanvasRenderingContext2D] | null {
  const cv = document.createElement("canvas");
  cv.width = cv.height = SIZE;
  const g = cv.getContext("2d");
  return g ? [cv, g] : null;
}

/** A gentle grain round `mid`, `spread` either side, each pixel its own. */
function grainOn(g: CanvasRenderingContext2D, mid: number, spread: number): void {
  const img = g.createImageData(SIZE, SIZE);
  for (let i = 0; i < SIZE * SIZE; i++) {
    const v = mid + (Math.random() * 2 - 1) * spread;
    img.data.set([v, v, v * 0.98, 255], i * 4);
  }
  g.putImageData(img, 0, 0);
}

/** One fibre: a short, slightly bent stroke, drawn again across each edge it crosses (so it tiles). */
function fibre(g: CanvasRenderingContext2D, light: boolean): void {
  const x = Math.random() * SIZE;
  const y = Math.random() * SIZE;
  const a = Math.random() * Math.PI;
  const len = 4 + Math.random() * 12;
  const bend = (Math.random() - 0.5) * 4;
  g.strokeStyle = light
    ? `rgb(255 255 250 / ${String(0.25 + Math.random() * 0.25)})`
    : `rgb(110 90 60 / ${String(0.04 + Math.random() * 0.08)})`;
  g.lineWidth = 0.4 + Math.random() * 0.7;
  for (const [ox, oy] of [
    [0, 0],
    [-SIZE, 0],
    [SIZE, 0],
    [0, -SIZE],
    [0, SIZE],
  ]) {
    g.beginPath();
    g.moveTo(x + (ox ?? 0), y + (oy ?? 0));
    g.quadraticCurveTo(
      x + (ox ?? 0) + Math.cos(a) * len * 0.5 + bend,
      y + (oy ?? 0) + Math.sin(a) * len * 0.5 - bend,
      x + (ox ?? 0) + Math.cos(a) * len,
      y + (oy ?? 0) + Math.sin(a) * len,
    );
    g.stroke();
  }
}

function paper(): string {
  const made = canvas();
  if (!made) return "none";
  const [cv, g] = made;
  grainOn(g, 246, 9);
  for (let i = 0; i < 650; i++) fibre(g, false);
  for (let i = 0; i < 300; i++) fibre(g, true);
  return `url(${cv.toDataURL("image/png")})`;
}

function print(): string {
  const made = canvas();
  if (!made) return "none";
  const [cv, g] = made;
  grainOn(g, 128, 14);
  return `url(${cv.toDataURL("image/png")})`;
}

let made: { paper: string; print: string } | undefined;

/** The textures, set on `on` as --paper and --print (drawn the first time). */
export function printOn(on: HTMLElement): void {
  made ??= { paper: paper(), print: print() };
  on.style.setProperty("--paper", made.paper);
  on.style.setProperty("--print", made.print);
}
