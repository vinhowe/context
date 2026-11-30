import { type Tier } from "../e2e-types.ts";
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

export interface Slice5Outcome {
  id: string;
  tier: Tier;
  features: readonly Slice5FeatureId[];
  status: "passed" | "failed" | "manifest";
  ms: number;
  error?: string;
}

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

function checkUniqueIds(tests: readonly Slice5TestCase[]): void {
  const seen = new Set<string>();
  for (const tc of tests) {
    if (seen.has(tc.id)) throw new Error(`Duplicate Slice 5 test ID: ${tc.id}`);
    seen.add(tc.id);
  }
}

interface ManifestTallies {
  byTier: Record<Tier, number>;
  t1: Map<Slice5FeatureId, number>;
  t2: Map<Slice5FeatureId, number>;
  t3Features: Set<Slice5FeatureId>;
  smokeCount: number;
}

function tallyManifest(tests: readonly Slice5TestCase[]): ManifestTallies {
  const byTier: Record<Tier, number> = { 1: 0, 2: 0, 3: 0, 4: 0 };
  const t1 = new Map<Slice5FeatureId, number>();
  const t2 = new Map<Slice5FeatureId, number>();
  const t3Features = new Set<Slice5FeatureId>();
  let smokeCount = 0;

  for (const tc of tests) {
    byTier[tc.tier] += 1;
    if (tc.smoke) smokeCount += 1;
    if (tc.tier === 3) {
      for (const f of tc.features) t3Features.add(f);
      continue;
    }
    const target = tc.tier === 1 ? t1 : tc.tier === 2 ? t2 : null;
    if (!target) continue;
    for (const f of tc.features) target.set(f, (target.get(f) ?? 0) + 1);
  }
  return { byTier, t1, t2, t3Features, smokeCount };
}

export function validateSlice5Manifest(tests: readonly Slice5TestCase[]): {
  total: number;
  byTier: Record<Tier, number>;
  smokeCount: number;
} {
  checkUniqueIds(tests);
  const { byTier, t1, t2, t3Features, smokeCount } = tallyManifest(tests);
  for (const f of SLICE5_FEATURES) {
    if ((t1.get(f) ?? 0) < 5) throw new Error(`Tier 1 coverage < 5 for ${f}`);
    if ((t2.get(f) ?? 0) < 5) throw new Error(`Tier 2 coverage < 5 for ${f}`);
    if (!t3Features.has(f)) throw new Error(`Tier 3 missing coverage for ${f}`);
  }
  if (byTier[3] < 14) throw new Error(`Tier 3 coverage < 14: ${byTier[3]}`);
  if (byTier[4] < 7) throw new Error(`Tier 4 coverage < 7: ${byTier[4]}`);
  return { total: tests.length, byTier, smokeCount };
}

export function printSlice5Summary(outcomes: readonly Slice5Outcome[], screenshots: readonly string[]): void {
  console.log("\n=== Slice 5 E2E Summary by Tier ===");
  for (const tier of [1, 2, 3, 4] as const) {
    const sub = outcomes.filter((o) => o.tier === tier);
    const p = sub.filter((o) => o.status === "passed").length;
    const f = sub.filter((o) => o.status === "failed").length;
    const m = sub.filter((o) => o.status === "manifest").length;
    console.log(`Tier ${tier}: total=${sub.length} passed=${p} failed=${f} manifest=${m}`);
  }
  console.log("\n=== Slice 5 E2E Summary by Feature ===");
  for (const feat of SLICE5_FEATURES) {
    const sub = outcomes.filter((o) => o.features.includes(feat));
    const p = sub.filter((o) => o.status === "passed").length;
    const f = sub.filter((o) => o.status === "failed").length;
    console.log(`${feat.padEnd(4)} total=${String(sub.length).padEnd(3)} passed=${String(p).padEnd(3)} failed=${f}`);
  }
  if (screenshots.length > 0) {
    console.log(`\nSaved screenshots (${screenshots.length}):`);
    for (const s of screenshots) console.log(`  ${s}`);
  }
}
