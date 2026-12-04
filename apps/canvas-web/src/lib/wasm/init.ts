import * as wasmMod from "$canvas-wasm";
import { registerCanvasClientDelegates } from "#lib/wasm/client-delegates";

type WasmInitOutput = Awaited<ReturnType<typeof wasmMod.default>>;

let initPromise: Promise<WasmInitOutput> | null = null;

function bindDelegates(): void {
  registerCanvasClientDelegates({
    isSafeWidgetSnapshotUrl: wasmMod.isSafeWidgetSnapshotUrl,
    buildWidgetSrcdocJson: wasmMod.buildWidgetSrcdocJson,
    parseWidgetPostMessageJson: wasmMod.parseWidgetPostMessageJson,
    extractBoardMetaTitle: wasmMod.extractBoardMetaTitle,
    extractAgentTurnJson: wasmMod.extractAgentTurnJson,
    looksLikeSyncEnvelope: wasmMod.looksLikeSyncEnvelope,
    syncFsmInitJson: wasmMod.syncFsmInitJson,
    syncFsmStepJson: wasmMod.syncFsmStepJson,
    isWidgetLiveEligibleJson: wasmMod.isWidgetLiveEligibleJson,
    reconcileLiveWidgetPoolJson: wasmMod.reconcileLiveWidgetPoolJson,
    computeLiveWidgetSliceJson: wasmMod.computeLiveWidgetSliceJson,
  });
}

/** Initialize the `canvas-wasm` module once per page lifetime and register canonical Rust delegates. */
export function ensureCanvasWasm(): Promise<WasmInitOutput> {
  initPromise ??= wasmMod
    .default()
    .then((out) => {
      bindDelegates();
      return out;
    })
    .catch((err: unknown) => {
      initPromise = null;
      throw err;
    });
  return initPromise;
}
