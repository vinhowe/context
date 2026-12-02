import { type ManifestSummary, printSuiteSummary, validateTestManifest } from "../e2e/runner.ts";
import { type TestOutcome } from "../e2e/types.ts";
import { TIER1_F1 } from "./tier1-f1.ts";
import { TIER1_F2 } from "./tier1-f2.ts";
import { TIER1_F3_F4 } from "./tier1-f3-f4.ts";
import { TIER1_F5_F6 } from "./tier1-f5-f6.ts";
import { TIER1_F7 } from "./tier1-f7.ts";
import { TIER1_F8 } from "./tier1-f8.ts";
import { TIER1_F9 } from "./tier1-f9.ts";
import { TIER1_F10 } from "./tier1-f10.ts";
import { TIER1_F11 } from "./tier1-f11.ts";
import { TIER1_F12 } from "./tier1-f12.ts";
import { TIER1_F13 } from "./tier1-f13.ts";
import { TIER2_F1_F2 } from "./tier2-f1-f2.ts";
import { TIER2_F3 } from "./tier2-f3.ts";
import { TIER2_F4 } from "./tier2-f4.ts";
import { TIER2_F5 } from "./tier2-f5.ts";
import { TIER2_F6 } from "./tier2-f6.ts";
import { TIER2_F7 } from "./tier2-f7.ts";
import { TIER2_F8 } from "./tier2-f8.ts";
import { TIER2_F9 } from "./tier2-f9.ts";
import { TIER2_F10 } from "./tier2-f10.ts";
import { TIER2_F11 } from "./tier2-f11.ts";
import { TIER2_F12 } from "./tier2-f12.ts";
import { TIER2_F13 } from "./tier2-f13.ts";
import { TIER3_PAIRWISE_A } from "./tier3-pairwise.ts";
import { TIER3_PAIRWISE_B } from "./tier3-pairwise-b.ts";
import { TIER3_PAIRWISE_C } from "./tier3-pairwise-c.ts";
import { TIER4_SCENARIOS_A } from "./tier4-scenarios.ts";
import { TIER4_SCENARIOS_B } from "./tier4-scenarios-b.ts";
import { TIER4_SCENARIOS_C } from "./tier4-scenarios-c.ts";
import { SLICE5_FEATURES, type Slice5FeatureId, type Slice5TestCase } from "./types.ts";

export type Slice5Outcome = TestOutcome<Slice5FeatureId>;

export const SLICE5_TESTS: readonly Slice5TestCase[] = [
  ...TIER1_F1,
  ...TIER1_F2,
  ...TIER1_F3_F4,
  ...TIER1_F5_F6,
  ...TIER1_F7,
  ...TIER1_F8,
  ...TIER1_F9,
  ...TIER1_F10,
  ...TIER1_F11,
  ...TIER1_F12,
  ...TIER1_F13,
  ...TIER2_F1_F2,
  ...TIER2_F3,
  ...TIER2_F4,
  ...TIER2_F5,
  ...TIER2_F6,
  ...TIER2_F7,
  ...TIER2_F8,
  ...TIER2_F9,
  ...TIER2_F10,
  ...TIER2_F11,
  ...TIER2_F12,
  ...TIER2_F13,
  ...TIER3_PAIRWISE_A,
  ...TIER3_PAIRWISE_B,
  ...TIER3_PAIRWISE_C,
  ...TIER4_SCENARIOS_A,
  ...TIER4_SCENARIOS_B,
  ...TIER4_SCENARIOS_C,
];

export function validateSlice5Manifest(tests: readonly Slice5TestCase[]): ManifestSummary {
  return validateTestManifest(tests, {
    features: SLICE5_FEATURES,
    minTier1: 5,
    minTier2: 5,
    minTier3: 14,
    minTier4: 7,
    requireTier3PerFeature: true,
  });
}

export function printSlice5Summary(outcomes: readonly Slice5Outcome[], screenshots: readonly string[]): void {
  printSuiteSummary({
    label: "Slice 5 E2E",
    features: SLICE5_FEATURES,
    outcomes,
    screenshots,
  });
}
