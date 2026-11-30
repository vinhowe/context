import type { OklchColor } from "#lib/color";
import type { ConnectorStyleView, MixedValue, TextFont, TextSizing } from "#lib/wasm/types";

export interface FontVoiceOption {
  id: TextFont;
  label: string;
}

export interface TextSizingOption {
  id: TextSizing;
  copyId: string;
}

export interface TextSizePreset {
  id: string;
  copyId: string;
  sizePx: number;
}

/** Canonical target x-height ratio matching Rust `canvas_layout::TARGET_X_HEIGHT` and CSS `font-size-adjust: 0.52`. */
export const TARGET_X_HEIGHT = 0.52;

const SANS_X_HEIGHT = 504 / 1000;
const SANS_CAP_HEIGHT = 700 / 1000;

/**
 * Distance from the top of a single-line control of height `containerHeightPx` to the shared
 * alphabetic baseline so the normalized `[baseline .. capHeight]` ink band sits optically dead-center.
 */
export function capCenteredBaselinePx(containerHeightPx: number, nominalFontPx: number): number {
  const normalizedCapHeight = nominalFontPx * SANS_CAP_HEIGHT * (TARGET_X_HEIGHT / SANS_X_HEIGHT);
  return (containerHeightPx + normalizedCapHeight) * 0.5;
}

/** Curated 5-voice typography selector order (most-used first). */
export const FONT_VOICE_OPTIONS: readonly FontVoiceOption[] = [
  { id: "sans", label: "Sans" },
  { id: "serif", label: "Serif" },
  { id: "mono", label: "Mono" },
  { id: "sketch", label: "Comic" },
  { id: "rounded", label: "Rounded" },
];

/** Canonical Figma text sizing mode options matching Rust `TextSizing`. */
export const TEXT_SIZING_OPTIONS: readonly TextSizingOption[] = [
  { id: "auto_width", copyId: "text_sizing.auto_width" },
  { id: "auto_height", copyId: "text_sizing.auto_height" },
  { id: "fixed", copyId: "text_sizing.fixed" },
];

/** Canonical text size presets matching Rust `canvas_engine::TEXT_SIZE_PRESETS`. */
export const TEXT_SIZE_PRESETS: readonly TextSizePreset[] = [
  { id: "caption", copyId: "text_size.preset_caption", sizePx: 12 },
  { id: "body", copyId: "text_size.preset_body", sizePx: 16 },
  { id: "subheading", copyId: "text_size.preset_subheading", sizePx: 20 },
  { id: "heading", copyId: "text_size.preset_heading", sizePx: 28 },
  { id: "display", copyId: "text_size.preset_display", sizePx: 40 },
];

/** Match a uniform selection font size to its canonical preset, or `null` when mixed/custom. */
export function matchingTextSizePreset(size: MixedValue<number>): TextSizePreset | null {
  if (size === null) return null;
  return TEXT_SIZE_PRESETS.find((preset) => Math.abs(preset.sizePx - size) < 0.5) ?? null;
}

export type ConnectorCapPreset = "none" | "end" | "both";

export interface SwatchTolerance {
  l: number;
  c: number;
  h: number;
}

const DEFAULT_TOLERANCE: SwatchTolerance = { l: 0.03, c: 0.03, h: 5 };

/** True when `active` is a uniform color (not mixed/`null`) matching `swatch` in OKLCH space. */
export function sameOklchSwatch(
  swatch: OklchColor,
  active: MixedValue<OklchColor>,
  tol: SwatchTolerance = DEFAULT_TOLERANCE,
): boolean {
  if (active === null) return false;
  if (Math.abs(swatch.l - active.l) >= tol.l || Math.abs(swatch.c - active.c) >= tol.c) {
    return false;
  }
  if (Math.max(swatch.c, active.c) < 0.005) return true;
  const raw = Math.abs(swatch.h - active.h) % 360;
  const wrapped = Math.min(raw, 360 - raw);
  return wrapped < tol.h;
}

/** Format a numeric selection property readout (`"Mixed"` when multi-selection values disagree). */
export function formatMixedNumber(value: MixedValue<number>): string {
  return value === null ? "Mixed" : String(Math.round(value));
}

/** Map uniform connector caps to one of the 3 discrete toolbar presets, or `null` when mixed. */
export function connectorCapPreset(
  style: Pick<ConnectorStyleView, "start_cap" | "end_cap">,
): ConnectorCapPreset | null {
  if (style.start_cap === null || style.end_cap === null) return null;
  if (style.start_cap === "arrow" && style.end_cap === "arrow") return "both";
  if (style.start_cap === "none" && style.end_cap === "arrow") return "end";
  if (style.start_cap === "none" && style.end_cap === "none") return "none";
  return null;
}
