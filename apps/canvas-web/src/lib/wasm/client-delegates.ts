/**
 * Runtime delegate registry populated once `ensureCanvasWasm()` (browser) or
 * `node-preload.ts` (Node test runner) initializes `canvas-wasm`.
 * All pure client logic lives canonically in Rust `crates/canvas-client` with zero TS fallback copies.
 */
export interface CanvasClientDelegates {
  readonly isSafeWidgetSnapshotUrl: (url: string) => boolean;
  readonly buildWidgetSrcdocJson: (specJson: string) => string;
  readonly parseWidgetPostMessageJson: (rawJson: string) => string;
  readonly extractBoardMetaTitle: (raw: string) => string | undefined;
  readonly extractAgentTurnJson: (raw: string) => string;
  readonly looksLikeSyncEnvelope: (text: string) => boolean;
  readonly syncFsmInitJson: (configJson: string) => string;
  readonly syncFsmStepJson: (stateJson: string, eventJson: string) => string;
  readonly isWidgetLiveEligibleJson: (requestJson: string) => boolean;
  readonly reconcileLiveWidgetPoolJson: (requestJson: string) => string;
  readonly computeHitchMetricsJson: (samplesJson: string, budgetMs: number) => string;
  readonly inferDisplayRefreshJson: (samplesJson: string) => string;
  readonly resolveAdaptiveObsidian: (
    luminance: number,
    currentObsidian: boolean,
    fallbackLightTheme: boolean,
  ) => boolean;
  readonly rgbaToLumaGrid32: (rgba: Uint8Array, premultiplied: boolean) => Uint8Array;
  readonly sampleLumaGrid32: (grid: Uint8Array, u: number, v: number) => number;
  readonly computeLiveWidgetSliceJson: (requestJson: string) => string;
  readonly buildToolbarMeshPack: (assetJson: string) => Uint8Array;
  readonly buildContextLogoMeshPack: () => Uint8Array;
  readonly detectMediaMime: (header: Uint8Array) => string | undefined;
  readonly parsePdfPageRangeJson: (raw: string, maxPages: number) => string;
  readonly clampMediaWorldSizeJson: (naturalW: number, naturalH: number) => string;
  readonly clampPdfPageSizeJson: (widthPt: number, heightPt: number) => string;
  readonly parseTagsInputJson: (raw: string) => string;
  readonly queryBoardSwitcherJson: (requestJson: string) => string;
  readonly pickFallbackBoardJson: (boardsJson: string, deletedId: string) => string;
}

let activeDelegates: CanvasClientDelegates | null = null;

export function requireCanvasClientDelegates(): CanvasClientDelegates {
  if (!activeDelegates) {
    throw new Error(
      "canvas-wasm client delegates not initialized (call ensureCanvasWasm() in browser or preload via node-preload.ts)",
    );
  }
  return activeDelegates;
}

export function registerCanvasClientDelegates(delegates: CanvasClientDelegates): void {
  activeDelegates = delegates;
}
