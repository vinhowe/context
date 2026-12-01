import { buildVirtualStressScene } from "./dev-stress-scene.ts";
import { getCanvasHostConfig } from "./host-config.ts";
import { type BlobCache, computeSha256Hex } from "./media/blob-cache.ts";
import { isPerfHudDevEnvironment } from "./perf-hud.ts";
import type { CanvasSyncHandle, SyncTransportCallbacks } from "./sync.ts";
import type { CanvasBridge } from "./wasm/bridge.ts";

export { buildVirtualStressScene, type VirtualNodeWire } from "./dev-stress-scene.ts";

export const PERF_STRESS_BOARD_ID = "dev:perf-stress";
export const PERF_STRESS_BOARD_TITLE = "Perf Stress Benchmark (Virtual)";

/** True only in dev environments for the ephemeral in-memory stress benchmark board. */
export function isVirtualStressBoard(boardId: string): boolean {
  if (boardId !== PERF_STRESS_BOARD_ID) return false;
  const host = getCanvasHostConfig();
  return isPerfHudDevEnvironment({ apiBaseUrl: host.apiBaseUrl, wsBaseUrl: host.wsBaseUrl });
}

interface ProceduralBlob {
  sha256: string;
  bytes: Uint8Array;
}

let cachedProceduralBlobs: Promise<readonly ProceduralBlob[]> | null = null;

async function canvasToPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array | null> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) return null;
  return new Uint8Array(await blob.arrayBuffer());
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
  ctx.fillText(`MIPMAP LOD PATTERN #${variant + 1} · ${w}×${h}`, 64, 96);
}

async function generateProceduralBlobs(): Promise<readonly ProceduralBlob[]> {
  if (typeof document === "undefined") return [];
  const out: ProceduralBlob[] = [];
  for (let v = 0; v < 2; v++) {
    const canvas = document.createElement("canvas");
    canvas.width = 2048;
    canvas.height = 1152;
    const ctx = canvas.getContext("2d");
    if (!ctx) continue;
    paintTestPattern(ctx, canvas.width, canvas.height, v);
    const bytes = await canvasToPngBytes(canvas);
    if (!bytes) continue;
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
  blobCache?: BlobCache,
): CanvasSyncHandle {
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
        const scene = buildVirtualStressScene(blobs.map((b) => b.sha256));
        bridge.receiveSyncMsg(
          JSON.stringify({
            type: "snapshot",
            board_id: PERF_STRESS_BOARD_ID,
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
