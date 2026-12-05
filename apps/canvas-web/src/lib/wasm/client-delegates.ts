/**
 * Runtime delegate registry populated once `ensureCanvasWasm()` (browser) or
 * `node-preload.ts` (Node test runner) initializes `canvas-wasm`.
 * All pure client logic lives canonically in Rust `crates/canvas-client` with zero TS fallback copies.
 */
export interface CanvasClientDelegates {
  readonly staticCallJson: (reqJson: string) => string;
  readonly rgbaToLumaGrid32: (rgba: Uint8Array, premultiplied: boolean) => Uint8Array;
  readonly sampleLumaGrid32: (grid: Uint8Array, u: number, v: number) => number;
  readonly buildToolbarMeshPack: (assetJson: string) => Uint8Array;
  readonly buildContextLogoMeshPack: () => Uint8Array;
  readonly detectMediaMime: (header: Uint8Array) => string | undefined;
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

/** Invoke a cold stateless `canvas-client` RPC helper and return its raw JSON string. */
export function staticCallRaw(op: string, args?: Record<string, unknown>): string {
  return requireCanvasClientDelegates().staticCallJson(JSON.stringify(args ? { op, ...args } : { op }));
}

/** Invoke a cold stateless `canvas-client` RPC helper and parse its JSON response. */
export function staticCall<T>(op: string, args?: Record<string, unknown>): T {
  return JSON.parse(staticCallRaw(op, args)) as T;
}
