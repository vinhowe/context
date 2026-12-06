import { getCanvasHostConfig } from "./host-config.ts";
import { type BlobCache, computeSha256Hex } from "./media/blob-cache.ts";
import { isPerfHudDevEnvironment } from "./perf-hud.ts";
import type { CanvasSyncHandle, SyncTransportCallbacks } from "./sync.ts";
import type { CanvasBridge } from "./wasm/bridge.ts";
import { canvasCallVoid } from "./wasm/client-delegates.ts";

export type StressPresetId = "standard" | "mega";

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

interface HdrEncoder {
  pqByteFromSdrMult(sdrMult: number): number;
  injectPngCicpChunk(pngBytes: Uint8Array, primaries?: number, transfer?: number): Uint8Array;
}

let cachedProceduralBlobs: Promise<readonly ProceduralBlob[]> | null = null;

function pqRgb(enc: HdrEncoder, rMult: number, gMult: number, bMult: number): string {
  return `rgb(${enc.pqByteFromSdrMult(rMult)}, ${enc.pqByteFromSdrMult(gMult)}, ${enc.pqByteFromSdrMult(bMult)})`;
}

async function canvasToPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array | null> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) return null;
  return new Uint8Array(await blob.arrayBuffer());
}

function paintHdrPqPattern(ctx: CanvasRenderingContext2D, enc: HdrEncoder, w: number, h: number): void {
  ctx.fillStyle = pqRgb(enc, 0.06, 0.06, 0.08);
  ctx.fillRect(0, 0, w, h);

  const stops = [0.5, 1.0, 1.5, 2.0, 3.0, 4.0];
  const padX = 80;
  const gap = 24;
  const barW = Math.floor((w - padX * 2 - gap * (stops.length - 1)) / stops.length);
  stops.forEach((mult, i) => {
    const x = padX + i * (barW + gap);
    ctx.fillStyle = pqRgb(enc, mult, mult, mult);
    ctx.fillRect(x, 160, barW, 480);
    ctx.fillStyle = mult >= 1.0 ? pqRgb(enc, 0.05, 0.05, 0.06) : pqRgb(enc, 0.95, 0.95, 0.95);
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
    ctx.fillStyle = pqRgb(enc, r, g, b);
    ctx.fillRect(x, 690, swW, 340);
    ctx.fillStyle = pqRgb(enc, 0.05, 0.05, 0.06);
    ctx.font = "700 30px system-ui, sans-serif";
    ctx.fillText(label, x + 18, 996);
  });

  ctx.fillStyle = pqRgb(enc, 1.0, 1.0, 1.0);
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

async function generateProceduralBlobs(enc: HdrEncoder): Promise<readonly ProceduralBlob[]> {
  if (typeof document === "undefined") return [];
  const out: ProceduralBlob[] = [];
  for (let v = 0; v < 3; v++) {
    const canvas = document.createElement("canvas");
    canvas.width = 2048;
    canvas.height = 1152;
    const ctx = canvas.getContext("2d");
    if (!ctx) continue;
    if (v < 2) paintTestPattern(ctx, canvas.width, canvas.height, v);
    else paintHdrPqPattern(ctx, enc, canvas.width, canvas.height);
    const raw = await canvasToPngBytes(canvas);
    if (!raw) continue;
    const bytes = v === 2 ? enc.injectPngCicpChunk(raw, 12, 16) : raw;
    out.push({ sha256: await computeSha256Hex(bytes), bytes });
  }
  return out;
}

function getProceduralBlobs(enc: HdrEncoder): Promise<readonly ProceduralBlob[]> {
  cachedProceduralBlobs ??= generateProceduralBlobs(enc).catch(() => []);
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
        const blobs = blobCache ? await getProceduralBlobs(bridge) : [];
        if (isDisposed()) return;
        if (blobCache) {
          await Promise.all(blobs.map((b) => blobCache.putLocal(b.sha256, "image/png", b.bytes)));
        }
        if (isDisposed()) return;
        const scene = bridge.buildDevStressScene(
          preset,
          blobs.map((b) => b.sha256),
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
          canvasCallVoid(bridge.canvas, "apply_text_splice", {
            node_id: item.id,
            utf16_start: 0,
            utf16_delete_len: 0,
            insert_text: item.text,
            next_caret: 0,
          });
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
