import * as wasmMod from "$canvas-wasm";
import { registerCanvasClientDelegates } from "#lib/wasm/client-delegates";

type WasmInitOutput = Awaited<ReturnType<typeof wasmMod.default>>;

let initPromise: Promise<WasmInitOutput> | null = null;

function bindDelegates(): void {
  registerCanvasClientDelegates({
    staticCallJson: wasmMod.staticCallJson,
    rgbaToLumaGrid32: wasmMod.rgbaToLumaGrid32,
    sampleLumaGrid32: wasmMod.sampleLumaGrid32,
    buildToolbarMeshPack: wasmMod.buildToolbarMeshPack,
    buildContextLogoMeshPack: wasmMod.buildContextLogoMeshPack,
    detectMediaMime: wasmMod.detectMediaMime,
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
