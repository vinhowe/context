// Derives Ghostty canvas theme colors from the app's active light/dark CSS tokens
// and lazily registers T3's vendored Symbols Nerd Font for prompt glyphs.
import type { GhosttyColor, GhosttyTheme } from "$ghostty/core";
import symbolsFontUrl from "$ghostty/fonts/SymbolsNerdFontMono-Regular.woff2?url";

export const DEFAULT_TERMINAL_FONT_SIZE = 12;

const TERMINAL_GLYPH_FALLBACKS =
  '"Symbols Nerd Font Mono", "Symbols Nerd Font", "JetBrainsMono Nerd Font", ' +
  '"JetBrainsMono NF", "FiraCode Nerd Font", "Hack Nerd Font", "MesloLGS NF", ' +
  '"CaskaydiaCove Nerd Font", "PowerlineSymbols", monospace';

export const DEFAULT_TERMINAL_FONT_FAMILY = `"SF Mono", "SFMono-Regular", Menlo, Consolas, "Liberation Mono", ${TERMINAL_GLYPH_FALLBACKS}`;

let symbolsFontPromise: Promise<void> | null = null;

/** Load T3's vendored Nerd Font symbols face once so shell prompts render icons cleanly. */
export function ensureTerminalSymbolsFont(): Promise<void> {
  if (symbolsFontPromise !== null) return symbolsFontPromise;
  symbolsFontPromise = (async () => {
    if (typeof document === "undefined" || typeof FontFace === "undefined") return;
    try {
      const face = new FontFace("Symbols Nerd Font Mono", `url(${symbolsFontUrl})`);
      document.fonts.add(await face.load());
    } catch {
      // Ignore font load errors in restricted or headless environments.
    }
  })();
  return symbolsFontPromise;
}

function hexToRgb(hex: string): GhosttyColor {
  const value = Number.parseInt(hex.slice(1), 16);
  return { r: (value >> 16) & 255, g: (value >> 8) & 255, b: value & 255 };
}

const ANSI_PALETTES = {
  light: [
    "#1c1c1c",
    "#cd3131",
    "#0e7a2b",
    "#946800",
    "#0451a5",
    "#a626a4",
    "#057c99",
    "#555555",
    "#666666",
    "#dc2626",
    "#16a34a",
    "#b58900",
    "#2563eb",
    "#c026d3",
    "#0891b2",
    "#a3a3a3",
  ].map(hexToRgb),
  dark: [
    "#1a1a1a",
    "#f14c4c",
    "#16c680",
    "#e5c07b",
    "#4e9af1",
    "#c678dd",
    "#29b8db",
    "#d4d4d4",
    "#6b6b6b",
    "#ff6b6b",
    "#23d18b",
    "#f5e06b",
    "#6cb6ff",
    "#d68ce8",
    "#56d4e6",
    "#f5f5f5",
  ].map(hexToRgb),
} as const;

let probeCtx: CanvasRenderingContext2D | null = null;

function getProbeContext(): CanvasRenderingContext2D | null {
  if (probeCtx) return probeCtx;
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  probeCtx = canvas.getContext("2d", { willReadFrequently: true });
  return probeCtx;
}

/** Resolve any CSS color (including oklch(...) tokens) to an sRGB GhosttyColor via a 1x1 canvas. */
function resolveCssColorToGhostty(value: string, fallback: GhosttyColor): GhosttyColor {
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  const ctx = getProbeContext();
  if (!ctx) return fallback;
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = trimmed;
  ctx.fillRect(0, 0, 1, 1);
  const data = ctx.getImageData(0, 0, 1, 1).data;
  const alpha = data[3] ?? 0;
  if (alpha === 0) return fallback;
  return { r: data[0] ?? fallback.r, g: data[1] ?? fallback.g, b: data[2] ?? fallback.b };
}

function isDarkMode(el?: HTMLElement | null): boolean {
  if (typeof document === "undefined") return true;
  if (document.documentElement.classList.contains("dark")) return true;
  if (document.documentElement.classList.contains("light")) return false;
  const scheme = el ? getComputedStyle(el).colorScheme : getComputedStyle(document.documentElement).colorScheme;
  if (scheme === "dark") return true;
  if (scheme === "light" || typeof window === "undefined") return false;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function readToken(styles: CSSStyleDeclaration, name: string): string {
  return styles.getPropertyValue(name).trim();
}

function defaultThemeForScheme(dark: boolean): GhosttyTheme {
  return {
    background: dark ? { r: 20, g: 20, b: 20 } : { r: 255, g: 255, b: 255 },
    foreground: dark ? { r: 235, g: 235, b: 235 } : { r: 24, g: 24, b: 24 },
    cursor: dark ? { r: 224, g: 224, b: 224 } : { r: 32, g: 32, b: 32 },
    palette: dark ? ANSI_PALETTES.dark : ANSI_PALETTES.light,
    selectionBackground: dark ? "rgba(180, 203, 255, 0.28)" : "rgba(37, 99, 235, 0.2)",
  };
}

function firstNonEmpty(...values: readonly string[]): string {
  for (const v of values) {
    if (v.length > 0) return v;
  }
  return "";
}

/** Read a GhosttyTheme harmonized with the app's neutral OKLCH chrome and active appearance. */
export function readTerminalThemeFromDom(mountEl?: HTMLElement | null): GhosttyTheme {
  const base = defaultThemeForScheme(isDarkMode(mountEl));
  if (typeof document === "undefined") return base;
  const styles = getComputedStyle(mountEl ?? document.documentElement);
  const bgToken = firstNonEmpty(
    readToken(styles, "--terminal-background"),
    readToken(styles, "--background"),
    styles.backgroundColor,
  );
  const fgToken = firstNonEmpty(
    readToken(styles, "--terminal-foreground"),
    readToken(styles, "--foreground"),
    styles.color,
  );
  const cursorToken = firstNonEmpty(readToken(styles, "--terminal-cursor"), readToken(styles, "--foreground"));
  return {
    ...base,
    background: resolveCssColorToGhostty(bgToken, base.background),
    foreground: resolveCssColorToGhostty(fgToken, base.foreground),
    cursor: resolveCssColorToGhostty(cursorToken, base.cursor),
  };
}
