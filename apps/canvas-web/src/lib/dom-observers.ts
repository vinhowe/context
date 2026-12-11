const DARK_MEDIA_QUERY = "(prefers-color-scheme: dark)";

function matchDarkMedia(): MediaQueryList | null {
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia(DARK_MEDIA_QUERY);
  }
  return typeof globalThis.matchMedia === "function" ? globalThis.matchMedia(DARK_MEDIA_QUERY) : null;
}

/** Read current dark-theme preference, honoring explicit `<html>` `data-theme` or `.dark`/`.light` classes first. */
export function isDarkTheme(): boolean {
  if (typeof document !== "undefined") {
    const root = document.documentElement;
    const attr = root.getAttribute("data-theme");
    if (attr === "dark") return true;
    if (attr === "light") return false;
    if (root.classList.contains("dark")) return true;
    if (root.classList.contains("light")) return false;
  }
  return matchDarkMedia()?.matches ?? false;
}

/** Observe dark-theme preference changes (and optional `<html>` theme attribute mutations); returns `{ matches, dispose }`. */
export function observeDarkTheme(
  onChange: (isDark: boolean) => void,
  opts?: { immediate?: boolean; watchRootAttributes?: boolean },
): { readonly matches: boolean; dispose: () => void } {
  const mq = matchDarkMedia();
  const read = (): boolean => (opts?.watchRootAttributes ? isDarkTheme() : (mq?.matches ?? false));
  const notify = (): void => onChange(read());
  if (opts?.immediate) notify();
  mq?.addEventListener("change", notify);
  let attrObs: MutationObserver | null = null;
  if (opts?.watchRootAttributes && typeof MutationObserver !== "undefined" && typeof document !== "undefined") {
    attrObs = new MutationObserver(notify);
    attrObs.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme"] });
  }
  return {
    get matches(): boolean {
      return read();
    },
    dispose: () => {
      mq?.removeEventListener("change", notify);
      attrObs?.disconnect();
    },
  };
}

/** Cache an element's CSS size and bounding rect via `ResizeObserver` + passive `resize`/`scroll` invalidation. */
export function observeElementRect(
  el: HTMLElement,
  signal?: AbortSignal,
): {
  readonly size: { width: number; height: number };
  read: () => { left: number; top: number; width: number; height: number };
  dispose: () => void;
} {
  const size = { width: el.clientWidth, height: el.clientHeight };
  let rect: { left: number; top: number; width: number; height: number } | null = null;
  const invalidate = (): void => {
    rect = null;
  };
  const onResize = (): void => {
    size.width = el.clientWidth;
    size.height = el.clientHeight;
    rect = null;
  };
  const obs = typeof ResizeObserver !== "undefined" ? new ResizeObserver(onResize) : null;
  obs?.observe(el);
  let ownAc: AbortController | null = null;
  const listenSignal = signal ?? (ownAc = new AbortController()).signal;
  if (typeof window !== "undefined") {
    window.addEventListener("resize", invalidate, { passive: true, signal: listenSignal });
    window.addEventListener("scroll", invalidate, { passive: true, capture: true, signal: listenSignal });
  }
  return {
    size,
    read: () => {
      if (rect) return rect;
      const r = el.getBoundingClientRect();
      rect = { left: r.left, top: r.top, width: r.width, height: r.height };
      return rect;
    },
    dispose: () => {
      obs?.disconnect();
      ownAc?.abort();
      rect = null;
    },
  };
}
