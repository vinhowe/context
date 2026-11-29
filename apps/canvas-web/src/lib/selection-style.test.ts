import assert from "node:assert/strict";
import test from "node:test";
import {
  capCenteredBaselinePx,
  connectorCapPreset,
  FONT_VOICE_OPTIONS,
  formatMixedNumber,
  sameOklchSwatch,
  TARGET_X_HEIGHT,
} from "./selection-style.ts";

void test("TARGET_X_HEIGHT and capCenteredBaselinePx optically center normalized caps", () => {
  assert.equal(TARGET_X_HEIGHT, 0.52);

  // Web 28px pill at 12px nominal font: normalized cap height = 12 * 0.7 * (0.52 / 0.504) ≈ 8.667px.
  const webCap = 12 * 0.7 * (0.52 / 0.504);
  const webBase = capCenteredBaselinePx(28, 12);
  assert.ok(Math.abs(webBase - 18.333333) < 1e-4);
  assert.ok(Math.abs(webBase - webCap - (28 - webBase)) < 1e-12);

  // iPad 36pt pill at 15pt nominal font: symmetric margins above caps and below baseline.
  const ipadCap = 15 * 0.7 * (0.52 / 0.504);
  const ipadBase = capCenteredBaselinePx(36, 15);
  assert.ok(Math.abs(ipadBase - 23.416667) < 1e-4);
  assert.ok(Math.abs(ipadBase - ipadCap - (36 - ipadBase)) < 1e-12);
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
