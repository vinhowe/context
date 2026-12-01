import { type ManifestSummary, printSuiteSummary, validateTestManifest } from "./e2e/runner.ts";
import { ALL_FEATURES, type TestCase, type TestOutcome } from "./e2e/types.ts";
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

export function validateManifest(tests: readonly TestCase[]): ManifestSummary {
  return validateTestManifest(tests, {
    features: ALL_FEATURES,
    minTier1: 5,
    minTier2: 5,
    minTier3: 19,
    minTier4: 10,
  });
}

export function printSummary(outcomes: readonly TestOutcome[], screenshots: readonly string[]): void {
  printSuiteSummary({
    label: "E2E",
    features: ALL_FEATURES,
    outcomes,
    screenshots,
    showManifestIds: true,
  });
}
