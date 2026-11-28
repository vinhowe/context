import { TIER1_3C_ALIGN } from "./e2e-t1-3c-align.ts";
import { TIER1_3C_CLIPBOARD } from "./e2e-t1-3c-clipboard.ts";
import { TIER1_3C_CONNECTOR } from "./e2e-t1-3c-connector.ts";
import { TIER1_3C_HIERARCHY } from "./e2e-t1-3c-hierarchy.ts";
import { TIER1_3C_SELECT } from "./e2e-t1-3c-select.ts";
import { TIER1_3C_TRANSFORM } from "./e2e-t1-3c-transform.ts";
import { TIER1_CMD_PALETTE } from "./e2e-t1-cmd-palette.ts";
import { TIER1_FTS5 } from "./e2e-t1-fts5.ts";
import { TIER1_IOS_TOUCH } from "./e2e-t1-ios-touch.ts";
import { TIER1_IPAD_CONTRACT } from "./e2e-t1-ipad-contract.ts";
import { TIER1_MULTIBOARD } from "./e2e-t1-multiboard.ts";
import { TIER1_MULTIBOARD_UI } from "./e2e-t1-multiboard-ui.ts";
import { TIER1_SECURITY } from "./e2e-t1-security.ts";
import { TIER1_SEMANTIC } from "./e2e-t1-semantic.ts";
import { TIER1_WIDGET_SANDBOX } from "./e2e-t1-widget-sandbox.ts";
import { TIER1_WIDGETS_API } from "./e2e-t1-widgets-api.ts";
import { TIER1_WIDGETS_CORE } from "./e2e-t1-widgets-core.ts";
import { TIER2_3C_ALIGN } from "./e2e-t2-3c-align.ts";
import { TIER2_3C_CLIPBOARD } from "./e2e-t2-3c-clipboard.ts";
import { TIER2_3C_CONNECTOR } from "./e2e-t2-3c-connector.ts";
import { TIER2_3C_DEEP_SELECT } from "./e2e-t2-3c-deep-select.ts";
import { TIER2_3C_HIERARCHY } from "./e2e-t2-3c-hierarchy.ts";
import { TIER2_3C_SELECT } from "./e2e-t2-3c-select.ts";
import { TIER2_3C_TRANSFORM } from "./e2e-t2-3c-transform.ts";
import { TIER2_BOARD_SWITCHER } from "./e2e-t2-board-switcher.ts";
import { TIER2_CMD_PALETTE } from "./e2e-t2-cmd-palette.ts";
import { TIER2_IOS_TOUCH } from "./e2e-t2-ios-touch.ts";
import { TIER2_IPAD_CONTRACT } from "./e2e-t2-ipad-contract.ts";
import { TIER2_MULTIBOARD } from "./e2e-t2-multiboard.ts";
import { TIER2_SECURITY } from "./e2e-t2-security.ts";
import { TIER2_WIDGET_SANDBOX } from "./e2e-t2-widget-sandbox.ts";
import { TIER2_WIDGETS_API } from "./e2e-t2-widgets-api.ts";
import { TIER2_WIDGETS_CORE } from "./e2e-t2-widgets-core.ts";
import { TIER3_PAIRWISE_A } from "./e2e-t3-pairwise.ts";
import { TIER3_PAIRWISE_B } from "./e2e-t3-pairwise-b.ts";
import { TIER3_PAIRWISE_C } from "./e2e-t3-pairwise-c.ts";
import { TIER4_SCENARIOS_A } from "./e2e-t4-scenarios.ts";
import { TIER4_SCENARIOS_B } from "./e2e-t4-scenarios-b.ts";
import { ALL_FEATURES, type FeatureId, type TestCase, type TestOutcome, type Tier } from "./e2e-types.ts";

export const ALL_TESTS: readonly TestCase[] = [
  ...TIER1_MULTIBOARD,
  ...TIER1_FTS5,
  ...TIER1_SECURITY,
  ...TIER1_MULTIBOARD_UI,
  ...TIER1_CMD_PALETTE,
  ...TIER1_3C_SELECT,
  ...TIER1_3C_TRANSFORM,
  ...TIER1_3C_HIERARCHY,
  ...TIER1_3C_CLIPBOARD,
  ...TIER1_3C_ALIGN,
  ...TIER1_3C_CONNECTOR,
  ...TIER1_IOS_TOUCH,
  ...TIER1_WIDGETS_CORE,
  ...TIER1_SEMANTIC,
  ...TIER1_WIDGETS_API,
  ...TIER1_WIDGET_SANDBOX,
  ...TIER1_IPAD_CONTRACT,
  ...TIER2_MULTIBOARD,
  ...TIER2_SECURITY,
  ...TIER2_BOARD_SWITCHER,
  ...TIER2_CMD_PALETTE,
  ...TIER2_3C_SELECT,
  ...TIER2_3C_DEEP_SELECT,
  ...TIER2_3C_TRANSFORM,
  ...TIER2_3C_HIERARCHY,
  ...TIER2_3C_CLIPBOARD,
  ...TIER2_3C_ALIGN,
  ...TIER2_3C_CONNECTOR,
  ...TIER2_IOS_TOUCH,
  ...TIER2_WIDGETS_CORE,
  ...TIER2_WIDGETS_API,
  ...TIER2_WIDGET_SANDBOX,
  ...TIER2_IPAD_CONTRACT,
  ...TIER3_PAIRWISE_A,
  ...TIER3_PAIRWISE_B,
  ...TIER3_PAIRWISE_C,
  ...TIER4_SCENARIOS_A,
  ...TIER4_SCENARIOS_B,
];

function checkUniqueIds(tests: readonly TestCase[]): void {
  const seen = new Set<string>();
  for (const tc of tests) {
    if (seen.has(tc.id)) throw new Error(`Duplicate test ID in manifest: ${tc.id}`);
    seen.add(tc.id);
  }
}

function countCoverage(tests: readonly TestCase[]): {
  byTier: Record<Tier, number>;
  t1ByFeat: Map<FeatureId, number>;
  t2ByFeat: Map<FeatureId, number>;
  smokeCount: number;
} {
  const byTier: Record<Tier, number> = { 1: 0, 2: 0, 3: 0, 4: 0 };
  const t1ByFeat = new Map<FeatureId, number>();
  const t2ByFeat = new Map<FeatureId, number>();
  let smokeCount = 0;

  for (const tc of tests) {
    byTier[tc.tier] += 1;
    if (tc.smoke) smokeCount += 1;
    const target = tc.tier === 1 ? t1ByFeat : tc.tier === 2 ? t2ByFeat : null;
    if (!target) continue;
    for (const f of tc.features) target.set(f, (target.get(f) ?? 0) + 1);
  }
  return { byTier, t1ByFeat, t2ByFeat, smokeCount };
}

export function validateManifest(tests: readonly TestCase[]): {
  total: number;
  byTier: Record<Tier, number>;
  smokeCount: number;
} {
  checkUniqueIds(tests);
  const { byTier, t1ByFeat, t2ByFeat, smokeCount } = countCoverage(tests);
  for (const f of ALL_FEATURES) {
    if ((t1ByFeat.get(f) ?? 0) < 5) throw new Error(`Tier 1 coverage < 5 for ${f}`);
    if ((t2ByFeat.get(f) ?? 0) < 5) throw new Error(`Tier 2 coverage < 5 for ${f}`);
  }
  if (byTier[3] < 19) throw new Error(`Tier 3 coverage < 19: ${byTier[3]}`);
  if (byTier[4] < 10) throw new Error(`Tier 4 coverage < 10: ${byTier[4]}`);
  return { total: tests.length, byTier, smokeCount };
}

export function printSummary(outcomes: readonly TestOutcome[], screenshots: readonly string[]): void {
  console.log("\n=== E2E Summary by Tier ===");
  for (const tier of [1, 2, 3, 4] as const) {
    const sub = outcomes.filter((o) => o.tier === tier);
    const p = sub.filter((o) => o.status === "passed").length;
    const f = sub.filter((o) => o.status === "failed").length;
    const m = sub.filter((o) => o.status === "manifest").length;
    console.log(`Tier ${tier}: total=${sub.length} passed=${p} failed=${f} manifest=${m}`);
  }
  console.log("\n=== E2E Summary by Feature ===");
  for (const feat of ALL_FEATURES) {
    const sub = outcomes.filter((o) => o.features.includes(feat));
    const p = sub.filter((o) => o.status === "passed").length;
    const f = sub.filter((o) => o.status === "failed").length;
    const m = sub.filter((o) => o.status === "manifest").length;
    console.log(
      `${feat.padEnd(4)} total=${String(sub.length).padEnd(3)} passed=${String(p).padEnd(3)} failed=${String(f).padEnd(3)} manifest=${m}`,
    );
  }
  const manifestIds = outcomes.filter((o) => o.status === "manifest").map((o) => o.id);
  if (manifestIds.length > 0) {
    console.log(`\nManifest-verified (--mode=smoke unmerged): ${manifestIds.length} [${manifestIds.join(", ")}]`);
  }
  if (screenshots.length > 0) {
    console.log(`\nSaved screenshots (${screenshots.length}):`);
    for (const s of screenshots) console.log(`  ${s}`);
  }
}
