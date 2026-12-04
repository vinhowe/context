import * as wasmMod from "$canvas-wasm";
import { type CanvasClientDelegates, registerCanvasClientDelegates } from "#lib/wasm/client-delegates";

type WasmInitOutput = Awaited<ReturnType<typeof wasmMod.default>>;

const DELEGATE_KEYS: readonly (keyof CanvasClientDelegates)[] = [
  "isSafeWidgetSnapshotUrl",
  "buildWidgetSrcdocJson",
  "parseWidgetPostMessageJson",
  "extractBoardMetaTitle",
  "extractAgentTurnJson",
  "classifySyncCloseCode",
  "classifySyncHttpStatus",
  "computeLiveWidgetSliceJson",
  "remapQuadUvsForSliceJson",
];

let initPromise: Promise<WasmInitOutput> | null = null;

function bindOptionalDelegates(): void {
  const mod: Partial<CanvasClientDelegates> = wasmMod;
  const bound: { -readonly [K in keyof CanvasClientDelegates]?: CanvasClientDelegates[K] } = {};
  for (const key of DELEGATE_KEYS) {
    const fn = mod[key];
    if (typeof fn === "function") Object.assign(bound, { [key]: fn });
  }
  registerCanvasClientDelegates(bound);
}

/** Initialize the `canvas-wasm` module once per page lifetime and register canonical Rust delegates. */
export function ensureCanvasWasm(): Promise<WasmInitOutput> {
  initPromise ??= wasmMod
    .default()
    .then((out) => {
      bindOptionalDelegates();
      return out;
    })
    .catch((err: unknown) => {
      initPromise = null;
      throw err;
    });
  return initPromise;
}
