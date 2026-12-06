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

export function hasCanvasClientDelegates(): boolean {
  return activeDelegates !== null;
}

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

export interface CanvasRpcTarget {
  callJson(reqJson: string): string;
}

/** Invoke a cold stateful `WasmCanvas` RPC op and return its raw JSON string. */
export function canvasCallRaw(canvas: CanvasRpcTarget, op: string, args?: Record<string, unknown>): string {
  return canvas.callJson(JSON.stringify(args ? { op, ...args } : { op }));
}

/** Invoke a cold stateful `WasmCanvas` RPC op and parse its JSON response (returning `fallback` on error). */
export function canvasCall<T>(
  canvas: CanvasRpcTarget,
  op: string,
  args: Record<string, unknown> | undefined,
  fallback: T,
): T {
  try {
    return JSON.parse(canvasCallRaw(canvas, op, args)) as T;
  } catch {
    return fallback;
  }
}

/** Invoke a fire-and-forget cold stateful `WasmCanvas` RPC op (no-op if `canvas` is null/undefined). */
export function canvasCallVoid(
  canvas: CanvasRpcTarget | null | undefined,
  op: string,
  args?: Record<string, unknown>,
): void {
  if (!canvas) return;
  canvasCallRaw(canvas, op, args);
}
