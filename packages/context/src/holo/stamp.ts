// The site's icon as the foil's stamp: where its hologram is embossed (foil.wgsl iconHolo). A
// square of STAMP pixels, white, its alpha the icon's shape: the icon's own transparency; or, for
// an icon drawn on a solid ground (as most are), how far each pixel is from the ground's colour.

export const STAMP = 128;

/** Every edge pixel is opaque: the icon is drawn on a ground. */
function onGround(px: Uint8ClampedArray): boolean {
  for (let i = 0; i < STAMP; i++) {
    const edges = [i, (STAMP - 1) * STAMP + i, i * STAMP, i * STAMP + STAMP - 1];
    if (edges.some((p) => (px[p * 4 + 3] ?? 0) < 240)) return false;
  }
  return true;
}

/** How much of the icon a pixel is: against the ground's colour, or by its own alpha. */
function shapeAt(px: Uint8ClampedArray, i: number, ground: readonly number[] | null): number {
  const a = px[i * 4 + 3] ?? 0;
  if (!ground) return a;
  let d = 0;
  for (let c = 0; c < 3; c++) d += Math.abs((px[i * 4 + c] ?? 0) - (ground[c] ?? 0));
  return Math.min(255, d) * (a / 255);
}

/** The stamp of an icon (a data URL); blank when there's none, or it can't be read. */
export async function stampOf(icon: string | undefined): Promise<Uint8Array<ArrayBuffer>> {
  const out = new Uint8Array(STAMP * STAMP * 4);
  if (!icon) return out;
  const img = new Image();
  img.src = icon;
  try {
    await img.decode();
  } catch {
    return out;
  }
  const cv = document.createElement("canvas");
  cv.width = cv.height = STAMP;
  const g = cv.getContext("2d", { willReadFrequently: true });
  if (!g) return out;
  g.imageSmoothingQuality = "high";
  g.drawImage(img, 0, 0, STAMP, STAMP);
  const px = g.getImageData(0, 0, STAMP, STAMP).data;
  const ground = onGround(px) ? [px[0] ?? 0, px[1] ?? 0, px[2] ?? 0] : null;
  for (let i = 0; i < STAMP * STAMP; i++) out.set([255, 255, 255, shapeAt(px, i, ground)], i * 4);
  return out;
}
