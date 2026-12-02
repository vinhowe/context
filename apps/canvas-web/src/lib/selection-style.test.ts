import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import {
  capCenteredBaselinePx,
  connectorCapPreset,
  FONT_VOICE_OPTIONS,
  formatMixedNumber,
  formatTextSizeTrigger,
  getStyleSchema,
  hydrateStyleSchema,
  matchingTextSizePreset,
  parseCustomTextSize,
  parseStyleSchema,
  sameOklchSwatch,
  TARGET_X_HEIGHT,
  TEXT_SIZING_OPTIONS,
} from "./selection-style.ts";

void test("TARGET_X_HEIGHT and capCenteredBaselinePx optically center normalized caps", () => {
  assert.equal(TARGET_X_HEIGHT, 0.52);

  // Web 28px pill at 12px nominal font: normalized cap height = 12 * 0.7 * (0.52 / 0.504) ≈ 8.667px.
  const webCap = 12 * 0.7 * (0.52 / 0.504);
  const webBase = capCenteredBaselinePx(28, 12);
  assert.ok(Math.abs(webBase - 18.333333) < 1e-4);
  assert.ok(Math.abs(webBase - webCap - (28 - webBase)) < 1e-12);

  // Matches CSS `text-box: trim-both cap alphabetic` vertical centering inside h-7 (28px):
  // top margin above caps == bottom margin below baseline == (28 - webCap) / 2.
  const trimmedTopMargin = (28 - webCap) * 0.5;
  assert.ok(Math.abs(webBase - (trimmedTopMargin + webCap)) < 1e-12);

  // iPad 36pt pill at 15pt nominal font: symmetric margins above caps and below baseline.
  const ipadCap = 15 * 0.7 * (0.52 / 0.504);
  const ipadBase = capCenteredBaselinePx(36, 15);
  assert.ok(Math.abs(ipadBase - 23.416667) < 1e-4);
  assert.ok(Math.abs(ipadBase - ipadCap - (36 - ipadBase)) < 1e-12);
});

void test("shared ui-theme defines canonical ui-trim utility using CSS text-box cap alphabetic trim", () => {
  const themePath = resolve(import.meta.dirname, "../../../../packages/ui-theme/theme.css");
  const css = readFileSync(themePath, "utf8");
  assert.match(css, /@utility ui-trim\s*\{[\s\S]*?text-box:\s*trim-both cap alphabetic;/);
  assert.match(css, /& > :not\(svg\)\s*\{\s*text-box:\s*trim-both cap alphabetic;/);
  assert.match(
    css,
    /@utility ui-trim\s*\{[\s\S]*?padding-block:\s*0\.25em;[\s\S]*?margin-block:\s*-0\.25em;/,
    "ui-trim must expand and cancel block clipping padding on truncated text so descenders (p, g, y) are never sliced",
  );
});

void test("optical cap-trim vertical offset matches OpenType font slack direction across all bundled voices", () => {
  // Exact OpenType hhea/OS2 metrics (in em) mirroring iPad `CanvasFonts.opticalCapTrimOffset(for:)`:
  // topSlack = asc - cap, bottomSlack = -desc, deltaY (+y downward) = (bottomSlack - topSlack) / 2.
  const deltaY = (asc: number, cap: number, desc: number): number => (-desc - (asc - cap)) * 0.5;

  // DM Sans: bottomSlack (0.310) > topSlack (0.292) -> caps sit high -> shift down (+0.009em).
  assert.ok(Math.abs(deltaY(0.992, 0.7, -0.31) - 0.009) < 1e-9);
  // Comic Relief: bottomSlack (0.3403) > topSlack (0.2959) -> shift down (~+0.0222em).
  assert.ok(deltaY(2160 / 2048, 1554 / 2048, -697 / 2048) > 0.02);
  // Source Serif Pro: bottomSlack (0.335) > topSlack (0.248) -> shift down (+0.0435em).
  assert.ok(Math.abs(deltaY(0.918, 0.67, -0.335) - 0.0435) < 1e-9);
  // IBM Plex Mono: topSlack (0.327) > bottomSlack (0.275) -> caps sit low -> shift up (-0.026em).
  assert.ok(Math.abs(deltaY(1.025, 0.698, -0.275) - -0.026) < 1e-9);
  // Allo Friendly: symmetric slack (0.2412 == 0.2412) -> 0 shift.
  assert.ok(Math.abs(deltaY(1984 / 2048, 1490 / 2048, -494 / 2048)) < 1e-9);
});

void test("FONT_VOICE_OPTIONS uses frequency order with Rounded label", () => {
  assert.deepEqual(FONT_VOICE_OPTIONS, [
    { id: "sans", label: "Sans" },
    { id: "serif", label: "Serif" },
    { id: "mono", label: "Mono" },
    { id: "sketch", label: "Comic" },
    { id: "rounded", label: "Rounded" },
  ]);
});

void test("TEXT_SIZING_OPTIONS exposes Auto width, Auto height, and Fixed modes in order", () => {
  assert.deepEqual(TEXT_SIZING_OPTIONS, [
    { id: "auto_width", copyId: "text_sizing.auto_width" },
    { id: "auto_height", copyId: "text_sizing.auto_height" },
    { id: "fixed", copyId: "text_sizing.fixed" },
  ]);
});

const SAMPLE_RUST_STYLE_SCHEMA = JSON.stringify({
  text_font_size_min_px: 10,
  text_font_size_max_px: 128,
  text_size_presets: [
    { id: "sm", short_label: "S", copy_id: "text_size.preset_sm", fallback_label: "Small", size_px: 16 },
    { id: "md", short_label: "M", copy_id: "text_size.preset_md", fallback_label: "Medium", size_px: 24 },
    { id: "lg", short_label: "L", copy_id: "text_size.preset_lg", fallback_label: "Large", size_px: 40 },
    { id: "xl", short_label: "XL", copy_id: "text_size.preset_xl", fallback_label: "Extra large", size_px: 64 },
  ],
});

void test("parseStyleSchema and hydrateStyleSchema validate Rust runtime metadata and reject malformed payloads", () => {
  assert.equal(parseStyleSchema("not-json"), null);
  assert.equal(parseStyleSchema("{}"), null);
  assert.equal(
    parseStyleSchema(JSON.stringify({ text_font_size_min_px: 50, text_font_size_max_px: 10, text_size_presets: [] })),
    null,
  );

  const hydrated = hydrateStyleSchema(SAMPLE_RUST_STYLE_SCHEMA);
  assert.equal(hydrated.textFontSizeMinPx, 10);
  assert.equal(hydrated.textFontSizeMaxPx, 128);
  assert.equal(hydrated.textSizePresets.length, 4);
  assert.deepEqual(getStyleSchema(), hydrated);
});

void test("matchingTextSizePreset and formatTextSizeTrigger handle hydrated FigJam presets, custom pts, and Mixed", () => {
  hydrateStyleSchema(SAMPLE_RUST_STYLE_SCHEMA);
  assert.equal(matchingTextSizePreset(16)?.id, "sm");
  assert.equal(matchingTextSizePreset(24.1)?.id, "md");
  assert.equal(matchingTextSizePreset(40)?.id, "lg");
  assert.equal(matchingTextSizePreset(64)?.id, "xl");
  assert.equal(matchingTextSizePreset(14), null);
  assert.equal(matchingTextSizePreset(22), null);
  assert.equal(matchingTextSizePreset(null), null);

  assert.equal(formatTextSizeTrigger(16), "S");
  assert.equal(formatTextSizeTrigger(24), "M");
  assert.equal(formatTextSizeTrigger(40), "L");
  assert.equal(formatTextSizeTrigger(64), "XL");
  assert.equal(formatTextSizeTrigger(14), "14");
  assert.equal(formatTextSizeTrigger(21.6), "22");
  assert.equal(formatTextSizeTrigger(null), "Mixed");
});

void test("parseCustomTextSize accepts numeric pt strings, clamps bounds, and rejects invalid input", () => {
  hydrateStyleSchema(SAMPLE_RUST_STYLE_SCHEMA);
  assert.equal(parseCustomTextSize("18"), 18);
  assert.equal(parseCustomTextSize(" 22pt "), 22);
  assert.equal(parseCustomTextSize("20 PX"), 20);
  assert.equal(parseCustomTextSize("14.6"), 15);
  assert.equal(parseCustomTextSize("4"), 10);
  assert.equal(parseCustomTextSize("250"), 128);
  assert.equal(parseCustomTextSize(""), null);
  assert.equal(parseCustomTextSize("0"), null);
  assert.equal(parseCustomTextSize("-12"), null);
  assert.equal(parseCustomTextSize("lg"), null);
});

void test("sameOklchSwatch returns false for mixed (null) colors", () => {
  const red = { l: 0.62, c: 0.21, h: 25, a: 1 };
  assert.equal(sameOklchSwatch(red, null), false);
});

void test("sameOklchSwatch matches uniform colors including achromatic hue invariance and 360 wrap", () => {
  const blackA = { l: 0.18, c: 0, h: 0, a: 1 };
  const blackB = { l: 0.18, c: 0, h: 220, a: 1 };
  assert.equal(sameOklchSwatch(blackA, blackB), true);

  const roseA = { l: 0.62, c: 0.2, h: 358, a: 1 };
  const roseB = { l: 0.62, c: 0.2, h: 1, a: 0.16 };
  assert.equal(sameOklchSwatch(roseA, roseB), true);

  const blue = { l: 0.55, c: 0.18, h: 255, a: 1 };
  assert.equal(sameOklchSwatch(roseA, blue), false);
});

void test("formatMixedNumber formats uniform rounded integers and Mixed when null", () => {
  assert.equal(formatMixedNumber(14.4), "14");
  assert.equal(formatMixedNumber(15.6), "16");
  assert.equal(formatMixedNumber(null), "Mixed");
});

void test("connectorCapPreset distinguishes uniform presets and returns null when mixed", () => {
  assert.equal(connectorCapPreset({ start_cap: "none", end_cap: "none" }), "none");
  assert.equal(connectorCapPreset({ start_cap: "none", end_cap: "arrow" }), "end");
  assert.equal(connectorCapPreset({ start_cap: "arrow", end_cap: "arrow" }), "both");
  assert.equal(connectorCapPreset({ start_cap: null, end_cap: "arrow" }), null);
  assert.equal(connectorCapPreset({ start_cap: "none", end_cap: null }), null);
  assert.equal(connectorCapPreset({ start_cap: null, end_cap: null }), null);
});
