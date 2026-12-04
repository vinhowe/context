import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { type CanvasClientDelegates, registerCanvasClientDelegates } from "./client-delegates.ts";

interface WasmPkgModule extends CanvasClientDelegates {
  initSync: (opts: { module: Uint8Array }) => unknown;
}

const REPO_ROOT = resolve(import.meta.dirname, "../../../../..");
const WASM_JS = resolve(REPO_ROOT, "crates/canvas-wasm/pkg/canvas_wasm.js");
const WASM_BIN = resolve(REPO_ROOT, "crates/canvas-wasm/pkg/canvas_wasm_bg.wasm");

if (!existsSync(WASM_JS) || !existsSync(WASM_BIN)) {
  throw new Error(
    `Missing prebuilt canvas-wasm pkg at ${WASM_JS}. Run \`just build-wasm\` before running @context/canvas-web tests.`,
  );
}

const mod = (await import(pathToFileURL(WASM_JS).href)) as WasmPkgModule;
mod.initSync({ module: readFileSync(WASM_BIN) });
registerCanvasClientDelegates({
  isSafeWidgetSnapshotUrl: mod.isSafeWidgetSnapshotUrl,
  buildWidgetSrcdocJson: mod.buildWidgetSrcdocJson,
  parseWidgetPostMessageJson: mod.parseWidgetPostMessageJson,
  extractBoardMetaTitle: mod.extractBoardMetaTitle,
  extractAgentTurnJson: mod.extractAgentTurnJson,
  looksLikeSyncEnvelope: mod.looksLikeSyncEnvelope,
  syncFsmInitJson: mod.syncFsmInitJson,
  syncFsmStepJson: mod.syncFsmStepJson,
  isWidgetLiveEligibleJson: mod.isWidgetLiveEligibleJson,
  reconcileLiveWidgetPoolJson: mod.reconcileLiveWidgetPoolJson,
  computeHitchMetricsJson: mod.computeHitchMetricsJson,
  inferDisplayRefreshJson: mod.inferDisplayRefreshJson,
  resolveAdaptiveObsidian: mod.resolveAdaptiveObsidian,
  rgbaToLumaGrid32: mod.rgbaToLumaGrid32,
  sampleLumaGrid32: mod.sampleLumaGrid32,
  computeLiveWidgetSliceJson: mod.computeLiveWidgetSliceJson,
  buildToolbarMeshPack: mod.buildToolbarMeshPack,
  buildContextLogoMeshPack: mod.buildContextLogoMeshPack,
  detectMediaMime: mod.detectMediaMime,
  parsePdfPageRangeJson: mod.parsePdfPageRangeJson,
  clampMediaWorldSizeJson: mod.clampMediaWorldSizeJson,
  clampPdfPageSizeJson: mod.clampPdfPageSizeJson,
  parseTagsInputJson: mod.parseTagsInputJson,
  queryBoardSwitcherJson: mod.queryBoardSwitcherJson,
  pickFallbackBoardJson: mod.pickFallbackBoardJson,
});
