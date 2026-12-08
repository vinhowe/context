// Pure favicon slot resolution so failed favicons render a blank aligned box instead of a broken image.

export type TabFaviconState = "image" | "blank";

/** Decide whether a tab favicon slot should render an `<img>` or a blank aligned placeholder. */
export function resolveTabFaviconState(src: string, failedSrc: string | null): TabFaviconState {
  const normalized = src.trim();
  if (!normalized || failedSrc === normalized) return "blank";
  return "image";
}
