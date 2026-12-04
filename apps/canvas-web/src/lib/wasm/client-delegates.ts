/**
 * Runtime delegate registry populated once `ensureCanvasWasm()` initializes `$canvas-wasm`.
 * Keeps pure Node unit tests CI-compatible without requiring a prebuilt `crates/canvas-wasm/pkg`,
 * while ensuring browser runtime executes the canonical Rust `canvas-client` implementations.
 */
export interface CanvasClientDelegates {
  readonly isSafeWidgetSnapshotUrl?: ((url: string) => boolean) | undefined;
  readonly buildWidgetSrcdocJson?: ((specJson: string) => string) | undefined;
  readonly parseWidgetPostMessageJson?: ((rawJson: string) => string) | undefined;
  readonly extractBoardMetaTitle?: ((raw: string) => string | undefined) | undefined;
  readonly extractAgentTurnJson?: ((raw: string) => string) | undefined;
  readonly classifySyncCloseCode?: ((code: number) => number) | undefined;
  readonly classifySyncHttpStatus?: ((status: number) => number) | undefined;
  readonly computeLiveWidgetSliceJson?: ((requestJson: string) => string) | undefined;
  readonly remapQuadUvsForSliceJson?: ((u0: number, v0: number, u1: number, v1: number) => string) | undefined;
}

let activeDelegates: CanvasClientDelegates = {};

export function getCanvasClientDelegates(): CanvasClientDelegates {
  return activeDelegates;
}

export function registerCanvasClientDelegates(delegates: CanvasClientDelegates): void {
  activeDelegates = delegates;
}
