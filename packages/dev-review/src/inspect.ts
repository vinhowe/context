// Geometry-based DOM element picker that reaches even `pointer-events-none` elements
// and extracts Svelte 5 dev provenance (`__svelte_meta`) + optional `[data-copy-id]` automatically.

interface BoxRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface InspectedTarget {
  element: HTMLElement;
  tag: string;
  copyId: string | null;
  svelteLoc: string | null;
  selector: string;
  text: string;
  rect: BoxRect;
}

interface SvelteMetaHost {
  __svelte_meta?: {
    loc?: {
      file?: string;
      line?: number;
      char?: number;
    };
  };
}

function extractSvelteLoc(el: HTMLElement): string | null {
  let cur: HTMLElement | null = el;
  while (cur) {
    const meta = (cur as unknown as SvelteMetaHost).__svelte_meta?.loc;
    if (meta?.file) {
      const shortFile = meta.file.replace(/^.*\/(apps|packages|src)\//, "$1/");
      return meta.line !== undefined ? `${shortFile}:${meta.line}` : shortFile;
    }
    cur = cur.parentElement;
  }
  return null;
}

function findCopyId(el: HTMLElement): string | null {
  const own = el.closest<HTMLElement>("[data-copy-id]")?.dataset.copyId;
  if (own) return own;
  const nested = el.querySelector<HTMLElement>("[data-copy-id]")?.dataset.copyId;
  return nested ?? null;
}

function buildSelector(el: HTMLElement): string {
  const parts: string[] = [];
  let cur: HTMLElement = el;
  while (cur.tagName !== "BODY" && parts.length < 4) {
    const tag = cur.tagName.toLowerCase();
    const copyId = cur.dataset.copyId;
    if (copyId) {
      parts.unshift(`${tag}[data-copy-id="${copyId}"]`);
      break;
    }
    const parent: HTMLElement | null = cur.parentElement;
    if (!parent) {
      parts.unshift(tag);
      break;
    }
    const siblings = Array.from(parent.children).filter((c) => c.tagName === cur.tagName);
    const idx = siblings.indexOf(cur) + 1;
    parts.unshift(siblings.length > 1 ? `${tag}:nth-of-type(${idx})` : tag);
    cur = parent;
  }
  return parts.join(" > ");
}

function isInspectableElement(el: HTMLElement): boolean {
  if (el.closest("[data-dev-overlay]")) return false;
  if (el.classList.contains("sr-only") || el.closest(".sr-only")) return false;
  const tag = el.tagName;
  if (tag === "CANVAS" || tag === "MAIN" || tag === "HEADER" || tag === "SVG" || tag === "PATH") {
    return false;
  }
  return true;
}

function scoreElement(el: HTMLElement, area: number): number {
  let bonus = 1;
  if (el.dataset.copyId) bonus = 0.25;
  else if (el.tagName === "BUTTON" || el.tagName === "A") bonus = 0.45;
  return area * bonus;
}

function rectContains(r: DOMRect, x: number, y: number): boolean {
  return r.width >= 4 && r.height >= 4 && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
}

/** Pick the most specific visible UI control at `(clientX, clientY)`, even inside `pointer-events-none`. */
export function pickInspectTarget(clientX: number, clientY: number): InspectedTarget | null {
  const candidates = document.body.querySelectorAll<HTMLElement>("*");
  let bestEl: HTMLElement | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  let bestRect: DOMRect | null = null;

  for (const el of candidates) {
    if (!isInspectableElement(el)) continue;
    const r = el.getBoundingClientRect();
    if (!rectContains(r, clientX, clientY)) continue;
    const score = scoreElement(el, r.width * r.height);
    if (score < bestScore) {
      bestScore = score;
      bestEl = el;
      bestRect = r;
    }
  }

  return bestEl && bestRect ? describeElement(bestEl, bestRect) : null;
}

function describeElement(el: HTMLElement, r = el.getBoundingClientRect()): InspectedTarget {
  const text = el.textContent.replace(/\s+/g, " ").trim().slice(0, 120);
  return {
    element: el,
    tag: el.tagName.toLowerCase(),
    copyId: findCopyId(el),
    svelteLoc: extractSvelteLoc(el),
    selector: buildSelector(el),
    text,
    rect: { x: r.left, y: r.top, width: r.width, height: r.height },
  };
}

/** Place the inspector popover near the inspected rect without clipping off the viewport. */
export function computePopoverPosition(rect: BoxRect, hasCopy: boolean): { x: number; y: number } {
  const margin = 8;
  const width = Math.min(360, window.innerWidth - margin * 2);
  const approxHeight = hasCopy ? 410 : 250;
  const maxX = Math.max(margin, window.innerWidth - width - margin);
  const maxY = Math.max(margin, window.innerHeight - approxHeight - margin);
  const preferBelow = rect.y + rect.height + 10;
  const y = preferBelow <= maxY ? preferBelow : Math.max(margin, rect.y - approxHeight - 10);
  const x = Math.min(maxX, Math.max(margin, rect.x));
  return { x, y };
}

/** Expand an element bounding box by `pad` pixels clamped to the viewport, or undefined if tiny. */
export function paddedCaptureRect(rect: BoxRect, pad = 24): BoxRect | undefined {
  const x = Math.max(0, Math.floor(rect.x - pad));
  const y = Math.max(0, Math.floor(rect.y - pad));
  const width = Math.min(window.innerWidth - x, Math.ceil(rect.width + pad * 2));
  const height = Math.min(window.innerHeight - y, Math.ceil(rect.height + pad * 2));
  return width > 16 && height > 16 ? { x, y, width, height } : undefined;
}
