// A card's words (plainWords, cohere.ts in shared), set as large as fits inside the border, a
// little above the middle, as coverage (white on black) for the foil pass to print. As the phone
// sets them.

function wrap(c: CanvasRenderingContext2D, text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const w of text.split(/\s+/).filter(Boolean)) {
    const t = line ? `${line} ${w}` : w;
    if (c.measureText(t).width > width && line) {
      lines.push(line);
      line = w;
    } else line = t;
  }
  if (line) lines.push(line);
  return lines;
}

/** The words alone, as large as fits inside the border, a little above the middle: their coverage,
 *  white on black, at `scale` pixels to the card's CSS pixel. */
export function wordsCanvas(text: string, w: number, h: number, scale: number): HTMLCanvasElement {
  const cv = document.createElement("canvas");
  cv.width = Math.round(w * scale);
  cv.height = Math.round(h * scale);
  const c = cv.getContext("2d");
  if (!c) return cv;
  c.fillStyle = "#000";
  c.fillRect(0, 0, cv.width, cv.height);
  c.scale(scale, scale);
  c.fillStyle = "#fff";
  const pad = w * 0.13;
  let size = w * 0.075;
  let lines: string[] = [];
  let lead = 0;
  for (; size > w * 0.036; size -= w * 0.0027) {
    c.font = `400 ${String(size)}px "Crimson Pro", Georgia, serif`;
    lines = wrap(c, text, w - pad * 2);
    lead = size * 1.32;
    if (lines.length * lead <= h - pad * 2 - w * 0.05) break;
  }
  let y = Math.max(pad + size, (h - lines.length * lead) * 0.44 + size * 0.95);
  for (const l of lines) {
    c.fillText(l, pad, y);
    y += lead;
  }
  return cv;
}
