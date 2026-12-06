import type { OklchColor } from "#lib/color";
import type { CardStyle, ConnectorStyleView, MixedValue, TextFont, TextSizing } from "#lib/wasm/types";

export interface VoiceSpec {
  readonly id: TextFont;
  readonly label: string;
  readonly xHeight: number;
  readonly capHeight: number;
  readonly ascent: number;
  readonly descent: number;
  readonly boldWeight: number;
  readonly headingTrackingEm: number;
}

export interface TextSizingOption {
  id: TextSizing;
  copyId: string;
}

export interface TextSizePreset {
  readonly id: string;
  readonly shortLabel: string;
  readonly copyId: string;
  readonly fallbackLabel: string;
  readonly sizePx: number;
}

interface CardFillPreset {
  readonly id: string;
  readonly label: string;
  readonly light: OklchColor;
  readonly dark: OklchColor;
}

interface CardShapePaddingSpec {
  readonly rect: readonly [number, number];
  readonly ellipse: readonly [number, number];
  readonly diamond: readonly [number, number];
  readonly loose: readonly [number, number];
  readonly narrowPadXRatio: number;
}

const DEFAULT_CARD_SHAPE_PADDING: CardShapePaddingSpec = {
  rect: [16, 14],
  ellipse: [28, 22],
  diamond: [36, 28],
  loose: [2, 0],
  narrowPadXRatio: 0.22,
};

export interface StyleSchema {
  readonly textFontSizeMinPx: number;
  readonly textFontSizeMaxPx: number;
  readonly textSizePresets: readonly TextSizePreset[];
  readonly targetXHeight: number;
  readonly proseLineHeightEm: number;
  readonly headingScales: readonly [number, number, number];
  readonly voices: readonly VoiceSpec[];
  readonly cardFillPresets: readonly CardFillPreset[];
  readonly cardShapePadding: CardShapePaddingSpec;
}

const EMPTY_STYLE_SCHEMA: StyleSchema = {
  textFontSizeMinPx: 10,
  textFontSizeMaxPx: 2048,
  textSizePresets: [],
  targetXHeight: 0.52,
  proseLineHeightEm: 1.4,
  headingScales: [1.5, 1.25, 1.08],
  voices: [],
  cardFillPresets: [],
  cardShapePadding: DEFAULT_CARD_SHAPE_PADDING,
};

let activeStyleSchema: StyleSchema = EMPTY_STYLE_SCHEMA;

interface StyleSchemaWire {
  text_font_size_min_px: number;
  text_font_size_max_px: number;
  text_size_presets: { id: string; short_label: string; copy_id: string; fallback_label: string; size_px: number }[];
  target_x_height: number;
  prose_line_height_em: number;
  heading_scales: [number, number, number];
  voices: {
    id: TextFont;
    label: string;
    x_height: number;
    cap_height: number;
    ascent: number;
    descent: number;
    bold_weight: number;
    heading_tracking_em: number;
  }[];
  card_fill_presets?: {
    id: string;
    label: string;
    light: OklchColor;
    dark: OklchColor;
  }[];
  card_shape_padding?: {
    rect: [number, number];
    ellipse: [number, number];
    diamond: [number, number];
    loose: [number, number];
    narrow_pad_x_ratio: number;
  };
}

const hasItems = (v: unknown): v is unknown[] => Array.isArray(v) && v.length > 0;
const isValidRange = (lo: unknown, hi: unknown): boolean =>
  typeof lo === "number" && typeof hi === "number" && hi >= lo;

function decodeStyleSchemaWire(rawJson: string): StyleSchemaWire | null {
  try {
    const w = JSON.parse(rawJson) as Partial<StyleSchemaWire> | null;
    if (!w || typeof w !== "object" || !hasItems(w.text_size_presets) || !hasItems(w.voices)) return null;
    return isValidRange(w.text_font_size_min_px, w.text_font_size_max_px) ? (w as StyleSchemaWire) : null;
  } catch {
    return null;
  }
}

/** Decode canonical style metadata JSON exported from trusted Rust (`style_schema`). */
export function parseStyleSchema(rawJson: string): StyleSchema | null {
  const w = decodeStyleSchemaWire(rawJson);
  if (!w) return null;
  return {
    textFontSizeMinPx: w.text_font_size_min_px,
    textFontSizeMaxPx: w.text_font_size_max_px,
    targetXHeight: w.target_x_height,
    proseLineHeightEm: w.prose_line_height_em,
    headingScales: w.heading_scales,
    textSizePresets: w.text_size_presets.map((p) => ({
      id: p.id,
      shortLabel: p.short_label,
      copyId: p.copy_id,
      fallbackLabel: p.fallback_label,
      sizePx: p.size_px,
    })),
    voices: w.voices.map((v) => ({
      id: v.id,
      label: v.label,
      xHeight: v.x_height,
      capHeight: v.cap_height,
      ascent: v.ascent,
      descent: v.descent,
      boldWeight: v.bold_weight,
      headingTrackingEm: v.heading_tracking_em,
    })),
    cardFillPresets: Array.isArray(w.card_fill_presets)
      ? w.card_fill_presets.map((p) => ({ id: p.id, label: p.label, light: p.light, dark: p.dark }))
      : [],
    cardShapePadding: w.card_shape_padding
      ? {
          rect: w.card_shape_padding.rect,
          ellipse: w.card_shape_padding.ellipse,
          diamond: w.card_shape_padding.diamond,
          loose: w.card_shape_padding.loose,
          narrowPadXRatio: w.card_shape_padding.narrow_pad_x_ratio,
        }
      : DEFAULT_CARD_SHAPE_PADDING,
  };
}

/** Resolve shape- and width-aware inner card padding matching Rust `canvas_layout::card_padding_for_width`. */
export function resolveCardPadPx(
  style: CardStyle,
  worldWidth?: number,
  schema: StyleSchema = activeStyleSchema,
): { x: number; y: number } {
  const pad = schema.cardShapePadding;
  if (style.chrome === "loose") return { x: pad.loose[0], y: pad.loose[1] };
  const [baseX, baseY] = style.shape === "ellipse" ? pad.ellipse : style.shape === "diamond" ? pad.diamond : pad.rect;
  if (worldWidth !== undefined && Number.isFinite(worldWidth) && worldWidth > 0) {
    return { x: Math.min(baseX, Math.max(4, worldWidth * pad.narrowPadXRatio)), y: baseY };
  }
  return { x: baseX, y: baseY };
}

/** Hydrate the runtime style schema from Rust WASM (`styleSchemaJson()`). */
export function hydrateStyleSchema(rawJson: string): StyleSchema {
  const parsed = parseStyleSchema(rawJson);
  if (parsed) activeStyleSchema = parsed;
  return activeStyleSchema;
}

/** Current runtime style schema exported by Rust (hydrated on WASM init). */
export function getStyleSchema(): StyleSchema {
  return activeStyleSchema;
}

/** Look up canonical Rust typography metadata for `font` from the active schema. */
export function getVoiceSpec(font: TextFont, schema: StyleSchema = activeStyleSchema): VoiceSpec | null {
  return schema.voices.find((v) => v.id === font) ?? null;
}

/**
 * Distance from the top of a single-line control of height `containerHeightPx` to the shared
 * alphabetic baseline so the normalized `[baseline .. capHeight]` ink band sits optically dead-center.
 */
export function capCenteredBaselinePx(
  containerHeightPx: number,
  nominalFontPx: number,
  schema: StyleSchema = activeStyleSchema,
): number {
  const sans = getVoiceSpec("sans", schema) ?? schema.voices[0];
  const xHeight = sans?.xHeight ?? 504 / 1000;
  const capHeight = sans?.capHeight ?? 700 / 1000;
  const normalizedCapHeight = nominalFontPx * capHeight * (schema.targetXHeight / xHeight);
  return (containerHeightPx + normalizedCapHeight) * 0.5;
}

/** Canonical Figma text sizing mode options matching Rust `TextSizing`. */
export const TEXT_SIZING_OPTIONS: readonly TextSizingOption[] = [
  { id: "auto_width", copyId: "text_sizing.auto_width" },
  { id: "auto_height", copyId: "text_sizing.auto_height" },
  { id: "fixed", copyId: "text_sizing.fixed" },
];

/** Match a uniform selection font size to its canonical preset, or `null` when mixed/custom. */
export function matchingTextSizePreset(
  size: MixedValue<number>,
  presets: readonly TextSizePreset[] = activeStyleSchema.textSizePresets,
): TextSizePreset | null {
  if (size === null) return null;
  return presets.find((preset) => Math.abs(preset.sizePx - size) < 0.5) ?? null;
}

/** Compact SelectionBar trigger text: preset badge (`S`/`M`/`L`/`XL`), custom `pt` integer, or `"Mixed"`. */
export function formatTextSizeTrigger(
  size: MixedValue<number>,
  presets: readonly TextSizePreset[] = activeStyleSchema.textSizePresets,
): string {
  if (size === null) return "Mixed";
  const preset = matchingTextSizePreset(size, presets);
  return preset ? preset.shortLabel : String(Math.round(size));
}

/** Parse a user-entered custom point size (accepting optional `pt`/`px` suffix) clamped to valid bounds. */
export function parseCustomTextSize(raw: string, schema: StyleSchema = activeStyleSchema): number | null {
  const cleaned = raw.trim().replace(/\s*(?:pt|px)$/i, "");
  if (!/^\d+(?:\.\d+)?$/.test(cleaned)) return null;
  const value = Number(cleaned);
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.round(Math.min(schema.textFontSizeMaxPx, Math.max(schema.textFontSizeMinPx, value)));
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
