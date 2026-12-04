import initCanvasWasm from "$canvas-wasm";

type WasmInitOutput = Awaited<ReturnType<typeof initCanvasWasm>>;

let initPromise: Promise<WasmInitOutput> | null = null;

/** Initialize the `canvas-wasm` module once per page lifetime and return its exports. */
export function ensureCanvasWasm(): Promise<WasmInitOutput> {
  initPromise ??= initCanvasWasm().catch((err: unknown) => {
    initPromise = null;
    throw err;
  });
  return initPromise;
}
