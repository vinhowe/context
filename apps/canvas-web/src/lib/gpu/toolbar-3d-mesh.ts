import { requireCanvasClientDelegates } from "../wasm/client-delegates.ts";

export interface ToolbarIconMeta {
  readonly id: string;
  readonly name: string;
  readonly shortcut: string;
  readonly bezStart: number;
  readonly bezCount: number;
  readonly chunkStart: number;
  readonly chunkCount: number;
  readonly rEst: number;
}

export interface IconMeshRange {
  readonly id: string;
  readonly indexStart: number;
  readonly indexCount: number;
}

export interface ToolbarMeshPack {
  readonly icons: readonly ToolbarIconMeta[];
  readonly ranges: readonly IconMeshRange[];
  readonly vertData: Float32Array;
  readonly idxData: Uint32Array;
  readonly vertCount: number;
  readonly bezData: Float32Array;
  readonly chunkData: Float32Array;
  readonly tileData: Float32Array;
}

const TOOLBAR_MESH_PACK_MAGIC = 0x544d5031;

interface PackMetaJson {
  readonly icons: readonly ToolbarIconMeta[];
  readonly ranges: readonly IconMeshRange[];
}

function unpackToolbarMeshPack(bytes: Uint8Array): ToolbarMeshPack {
  if (bytes.byteLength < 32) {
    throw new Error("Empty or truncated 3D toolbar mesh pack from canvas-wasm");
  }
  const aligned = bytes.byteOffset % 4 === 0 ? bytes : new Uint8Array(bytes.slice());
  const view = new DataView(aligned.buffer, aligned.byteOffset, aligned.byteLength);
  if (view.getUint32(0, true) !== TOOLBAR_MESH_PACK_MAGIC) {
    throw new Error("Invalid 3D toolbar mesh pack magic header");
  }
  const vertLen = view.getUint32(4, true);
  const idxLen = view.getUint32(8, true);
  const bezLen = view.getUint32(12, true);
  const chunkLen = view.getUint32(16, true);
  const tileLen = view.getUint32(20, true);
  const metaLen = view.getUint32(24, true);

  let off = aligned.byteOffset + 32;
  const vertData = new Float32Array(aligned.buffer, off, vertLen);
  off += vertLen * 4;
  const idxData = new Uint32Array(aligned.buffer, off, idxLen);
  off += idxLen * 4;
  const bezData = new Float32Array(aligned.buffer, off, bezLen);
  off += bezLen * 4;
  const chunkData = new Float32Array(aligned.buffer, off, chunkLen);
  off += chunkLen * 4;
  const tileData = new Float32Array(aligned.buffer, off, tileLen);
  off += tileLen * 4;

  const metaSlice = new Uint8Array(aligned.buffer, off, metaLen);
  const meta = JSON.parse(new TextDecoder().decode(metaSlice)) as PackMetaJson;
  return {
    icons: meta.icons,
    ranges: meta.ranges,
    vertData,
    idxData,
    vertCount: vertLen / 12,
    bezData,
    chunkData,
    tileData,
  };
}

/** Build packed 3D toolbar geometry and startup-bake buffers via canonical Rust `canvas-client`. */
export function buildToolbarMeshPack(assetJson: string): ToolbarMeshPack {
  return unpackToolbarMeshPack(requireCanvasClientDelegates().buildToolbarMeshPack(assetJson));
}

/** Build packed 3D mesh and bake buffers for the 5-lobe Context app icon via canonical Rust `canvas-client`. */
export function buildContextLogoMeshPack(): ToolbarMeshPack {
  return unpackToolbarMeshPack(requireCanvasClientDelegates().buildContextLogoMeshPack());
}
