// Pure favicon slot resolution so missing or failed favicons fall back to the globe icon instead of a broken image.

export type TabFaviconState = "image" | "fallback";

/** Decide whether a tab favicon slot should render an `<img>` or the fallback globe icon. */
export function resolveTabFaviconState(src: string, failedSrc: string | null): TabFaviconState {
  const normalized = src.trim();
  if (!normalized || failedSrc === normalized) return "fallback";
  return "image";
}
