export interface PointerMediaQueryLike {
  readonly matches: boolean;
  addEventListener(type: "change", listener: () => void): void;
  removeEventListener(type: "change", listener: () => void): void;
}

type MatchMediaFn = (query: string) => PointerMediaQueryLike;

const COARSE_POINTER_QUERY = "(pointer: coarse)";
const ROTATE_CURSOR_RE = /^rotate-(\d+)$/;
const ROTATE_ARROW_PATH =
  "M 19 7.75 L 14.5 4.25 L 14.5 6.5 A 8.5 8.5 0 0 0 6.5 14.5 L 4.25 14.5 L 7.75 19 L 11.25 14.5 L 9 14.5 A 6 6 0 0 1 14.5 9 L 14.5 11.25 Z";

const rotateCursorCache = new Map<number, string>();

function defaultMatchMedia(): MatchMediaFn | undefined {
  return typeof window !== "undefined" ? (query) => window.matchMedia(query) : undefined;
}

/** Detect whether the host platform's primary pointer is coarse (touch). */
export function isCoarsePrimaryPointer(
  matchMediaFn?: (query: string) => Pick<PointerMediaQueryLike, "matches">,
): boolean {
  const fn = matchMediaFn ?? defaultMatchMedia();
  return fn ? fn(COARSE_POINTER_QUERY).matches : false;
}

/** Subscribe to live primary pointer modality transitions (e.g. device emulation or docked pointer). */
export function observePrimaryInputCoarse(
  onChange: (coarse: boolean) => void,
  matchMediaFn?: MatchMediaFn,
): () => void {
  const fn = matchMediaFn ?? defaultMatchMedia();
  if (!fn) return () => undefined;
  const mq = fn(COARSE_POINTER_QUERY);
  const handleChange = (): void => onChange(mq.matches);
  mq.addEventListener("change", handleChange);
  return () => mq.removeEventListener("change", handleChange);
}

/** Build and cache a rotated Figma/tldraw-style SVG curved rotate cursor for `deg` (0° = NW corner). */
export function buildRotateCursorCss(deg: number): string {
  const norm = ((Math.round(deg) % 360) + 360) % 360;
  const cached = rotateCursorCache.get(norm);
  if (cached) return cached;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">` +
    `<g transform="rotate(${norm} 12 12)">` +
    `<path d="${ROTATE_ARROW_PATH}" fill="none" stroke="#fff" stroke-width="2.5" stroke-linejoin="round"/>` +
    `<path d="${ROTATE_ARROW_PATH}" fill="#111"/>` +
    `</g></svg>`;
  const css = `url("data:image/svg+xml,${encodeURIComponent(svg)}") 12 12, grab`;
  rotateCursorCache.set(norm, css);
  return css;
}

/** Translate Rust's `SelectionOverlayView.hover_cursor` token into a CSS cursor value. */
export function formatCanvasCursor(hoverCursor: string): string {
  const match = ROTATE_CURSOR_RE.exec(hoverCursor);
  if (match?.[1]) return buildRotateCursorCss(Number(match[1]));
  return hoverCursor || "default";
}
