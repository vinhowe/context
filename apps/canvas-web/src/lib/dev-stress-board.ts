import { buildVirtualStressScene, type StressPresetId } from "./dev-stress-scene.ts";
import { getCanvasHostConfig } from "./host-config.ts";
import { type BlobCache, computeSha256Hex } from "./media/blob-cache.ts";
import { isPerfHudDevEnvironment } from "./perf-hud.ts";
import type { CanvasSyncHandle, SyncTransportCallbacks } from "./sync.ts";
import type { CanvasBridge } from "./wasm/bridge.ts";

export { buildVirtualStressScene, type StressPresetId } from "./dev-stress-scene.ts";

export const PERF_STRESS_BOARD_ID = "dev:perf-stress";
export const PERF_STRESS_MEGA_BOARD_ID = "dev:perf-stress-mega";
const PERF_STRESS_BOARD_TITLE = "Perf Stress Benchmark (Virtual)";
const PERF_STRESS_MEGA_BOARD_TITLE = "Mega 10x Stress Benchmark (Virtual)";

/** Map a stress preset name to its virtual board ID. */
export function boardIdForStressPreset(preset: StressPresetId): string {
  return preset === "mega" ? PERF_STRESS_MEGA_BOARD_ID : PERF_STRESS_BOARD_ID;
}

/** Resolve which virtual stress preset a board ID represents, or `null` for normal boards. */
export function getStressPresetForBoardId(boardId: string): StressPresetId | null {
  if (boardId === PERF_STRESS_BOARD_ID) return "standard";
  if (boardId === PERF_STRESS_MEGA_BOARD_ID) return "mega";
  return null;
}

/** True when `boardId` matches a virtual stress benchmark board ID (independent of host env). */
export function isVirtualStressBoardId(boardId: string): boolean {
  return getStressPresetForBoardId(boardId) !== null;
}

/** Display title for a virtual stress board ID, or `null` for normal boards. */
export function getVirtualStressBoardTitle(boardId: string): string | null {
  if (boardId === PERF_STRESS_BOARD_ID) return PERF_STRESS_BOARD_TITLE;
  if (boardId === PERF_STRESS_MEGA_BOARD_ID) return PERF_STRESS_MEGA_BOARD_TITLE;
  return null;
}

/** True only in dev environments for an ephemeral in-memory stress benchmark board. */
export function isVirtualStressBoard(boardId: string): boolean {
  if (!isVirtualStressBoardId(boardId)) return false;
  const host = getCanvasHostConfig();
  return isPerfHudDevEnvironment({ apiBaseUrl: host.apiBaseUrl, wsBaseUrl: host.wsBaseUrl });
}

interface ProceduralBlob {
  sha256: string;
  bytes: Uint8Array;
}

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

let cachedProceduralBlobs: Promise<readonly ProceduralBlob[]> | null = null;

/** Encode a linear SDR luminance multiplier (1.0 = 203 nits) as an 8-bit ST 2084 PQ code value. */
export function pqByteFromSdrMult(sdrMult: number): number {
  const l = Math.max(0, Math.min(1, (sdrMult * 203) / 10000));
  const lm1 = l ** 0.1593017578125;
  const v = ((0.8359375 + 18.8515625 * lm1) / (1 + 18.6875 * lm1)) ** 78.84375;
  return Math.round(Math.max(0, Math.min(1, v)) * 255);
}

function pqRgb(rMult: number, gMult: number, bMult: number): string {
  return `rgb(${pqByteFromSdrMult(rMult)}, ${pqByteFromSdrMult(gMult)}, ${pqByteFromSdrMult(bMult)})`;
}

function crc32(bytes: Uint8Array): number {
  let c = 0xffff_ffff;
  for (const byte of bytes) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb8_8320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffff_ffff) >>> 0;
}

/** Splice a valid 16-byte PNG `cICP` chunk immediately after `IHDR` (default: Display P3 + ST 2084 PQ). */
export function injectPngCicpChunk(pngBytes: Uint8Array, primaries = 12, transfer = 16): Uint8Array {
  if (pngBytes.byteLength < 33 || PNG_SIG.some((b, i) => pngBytes[i] !== b)) return pngBytes;
  const ihdrLen =
    (((pngBytes[8] ?? 0) << 24) | ((pngBytes[9] ?? 0) << 16) | ((pngBytes[10] ?? 0) << 8) | (pngBytes[11] ?? 0)) >>> 0;
  const insertAt = 8 + 12 + ihdrLen;
  if (insertAt > pngBytes.byteLength) return pngBytes;

  const typeAndData = new Uint8Array([0x63, 0x49, 0x43, 0x50, primaries, transfer, 0, 1]);
  const crc = crc32(typeAndData);
  const chunk = new Uint8Array(16);
  chunk[3] = 4;
  chunk.set(typeAndData, 4);
  chunk[12] = (crc >>> 24) & 0xff;
  chunk[13] = (crc >>> 16) & 0xff;
  chunk[14] = (crc >>> 8) & 0xff;
  chunk[15] = crc & 0xff;

  const out = new Uint8Array(pngBytes.byteLength + chunk.byteLength);
  out.set(pngBytes.subarray(0, insertAt), 0);
  out.set(chunk, insertAt);
  out.set(pngBytes.subarray(insertAt), insertAt + chunk.byteLength);
  return out;
}

async function canvasToPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array | null> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) return null;
  return new Uint8Array(await blob.arrayBuffer());
}

function paintHdrPqPattern(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  ctx.fillStyle = pqRgb(0.06, 0.06, 0.08);
  ctx.fillRect(0, 0, w, h);

  const stops = [0.5, 1.0, 1.5, 2.0, 3.0, 4.0];
  const padX = 80;
  const gap = 24;
  const barW = Math.floor((w - padX * 2 - gap * (stops.length - 1)) / stops.length);
  stops.forEach((mult, i) => {
    const x = padX + i * (barW + gap);
    ctx.fillStyle = pqRgb(mult, mult, mult);
    ctx.fillRect(x, 160, barW, 480);
    ctx.fillStyle = mult >= 1.0 ? pqRgb(0.05, 0.05, 0.06) : pqRgb(0.95, 0.95, 0.95);
    ctx.font = "700 36px system-ui, sans-serif";
    ctx.fillText(mult === 1 ? "1.0x SDR" : `${mult.toFixed(1)}x EDR`, x + 20, 608);
  });

  const swatches: readonly [string, number, number, number][] = [
    ["P3 Red 2.5x", 2.5, 0.05, 0.05],
    ["P3 Green 2.5x", 0.05, 2.5, 0.05],
    ["P3 Cyan 2.5x", 0.05, 2.4, 2.5],
    ["P3 Gold 3.0x", 3.0, 2.1, 0.08],
    ["P3 Magenta 2.5x", 2.5, 0.08, 2.3],
  ];
  const swW = Math.floor((w - padX * 2 - gap * (swatches.length - 1)) / swatches.length);
  swatches.forEach(([label, r, g, b], i) => {
    const x = padX + i * (swW + gap);
    ctx.fillStyle = pqRgb(r, g, b);
    ctx.fillRect(x, 690, swW, 340);
    ctx.fillStyle = pqRgb(0.05, 0.05, 0.06);
    ctx.font = "700 30px system-ui, sans-serif";
    ctx.fillText(label, x + 18, 996);
  });

  ctx.fillStyle = pqRgb(1.0, 1.0, 1.0);
  ctx.font = "600 44px system-ui, sans-serif";
  ctx.fillText(`HDR PQ CALIBRATION (DISPLAY P3, 0.5x TO 4.0x EDR, ${w}x${h})`, padX, 102);
}

function paintTestPattern(ctx: CanvasRenderingContext2D, w: number, h: number, variant: number): void {
  const grad = ctx.createLinearGradient(0, 0, w, h);
  if (variant === 0) {
    grad.addColorStop(0, "#0f172a");
    grad.addColorStop(0.5, "#1d4ed8");
    grad.addColorStop(1, "#f97316");
  } else {
    grad.addColorStop(0, "#14532d");
    grad.addColorStop(0.5, "#0d9488");
    grad.addColorStop(1, "#eab308");
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = "rgba(255,255,255,0.22)";
  ctx.lineWidth = 2;
  for (let x = 0; x <= w; x += 64) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
  for (let y = 0; y <= h; y += 64) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }
  ctx.strokeStyle = "rgba(255,255,255,0.65)";
  ctx.lineWidth = 4;
  for (let r = 80; r <= 520; r += 55) {
    ctx.beginPath();
    ctx.arc(w * 0.5, h * 0.5, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.fillStyle = "rgba(255,255,255,0.9)";
  ctx.font = "600 44px system-ui, sans-serif";
  ctx.fillText(`MIPMAP LOD PATTERN #${variant + 1} (${w}x${h})`, 64, 96);
}

async function generateProceduralBlobs(): Promise<readonly ProceduralBlob[]> {
  if (typeof document === "undefined") return [];
  const out: ProceduralBlob[] = [];
  for (let v = 0; v < 3; v++) {
    const canvas = document.createElement("canvas");
    canvas.width = 2048;
    canvas.height = 1152;
    const ctx = canvas.getContext("2d");
    if (!ctx) continue;
    if (v < 2) paintTestPattern(ctx, canvas.width, canvas.height, v);
    else paintHdrPqPattern(ctx, canvas.width, canvas.height);
    const raw = await canvasToPngBytes(canvas);
    if (!raw) continue;
    const bytes = v === 2 ? injectPngCicpChunk(raw, 12, 16) : raw;
    out.push({ sha256: await computeSha256Hex(bytes), bytes });
  }
  return out;
}

function getProceduralBlobs(): Promise<readonly ProceduralBlob[]> {
  cachedProceduralBlobs ??= generateProceduralBlobs().catch(() => []);
  return cachedProceduralBlobs;
}

/** Ephemeral in-memory sync transport that hydrates a fresh stress benchmark on every open without server writes. */
export function createVirtualStressSync(
  bridge: CanvasBridge,
  callbacks: SyncTransportCallbacks,
  options?: { boardId?: string | undefined; blobCache?: BlobCache | undefined } | BlobCache,
): CanvasSyncHandle {
  const isBlobCache = options !== undefined && "putLocal" in options;
  const boardId = isBlobCache ? PERF_STRESS_BOARD_ID : (options?.boardId ?? PERF_STRESS_BOARD_ID);
  const blobCache = isBlobCache ? options : options?.blobCache;
  const preset: StressPresetId = getStressPresetForBoardId(boardId) ?? "standard";
  const state = { disposed: false };
  const isDisposed = (): boolean => state.disposed;
  return {
    start(): void {
      void (async () => {
        const blobs = blobCache ? await getProceduralBlobs() : [];
        if (isDisposed()) return;
        if (blobCache) {
          await Promise.all(blobs.map((b) => blobCache.putLocal(b.sha256, "image/png", b.bytes)));
        }
        if (isDisposed()) return;
        const scene = buildVirtualStressScene(
          blobs.map((b) => b.sha256),
          preset,
        );
        bridge.receiveSyncMsg(
          JSON.stringify({
            type: "snapshot",
            board_id: boardId,
            server_seq: 1,
            nodes: scene.nodes,
            acked_ops: [],
          }),
        );
        for (const item of scene.texts) {
          bridge.canvas.applyTextSplice(item.id, 0, 0, item.text, 0);
        }
        bridge.drainSyncOutbox();
        callbacks.onStatusChange("online", 0);
        callbacks.onRemoteUpdate();
      })();
    },
    flushOutbox(): void {
      bridge.drainSyncOutbox();
    },
    sendPresence(): void {
      // Ephemeral local-only board: no remote presence.
    },
    dispose(): void {
      state.disposed = true;
    },
  };
}
