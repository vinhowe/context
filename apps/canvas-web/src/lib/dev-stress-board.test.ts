import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import {
  boardIdForStressPreset,
  createVirtualStressSync,
  getStressPresetForBoardId,
  getVirtualStressBoardTitle,
  isVirtualStressBoardId,
  PERF_STRESS_BOARD_ID,
  PERF_STRESS_MEGA_BOARD_ID,
} from "./dev-stress-board.ts";
import { parseCicpColor } from "./media/gain-map.ts";
import { inspectImageColorCapabilities } from "./media/hdr-image.ts";
import type { CanvasBridge } from "./wasm/bridge.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const WASM_JS_PATH = resolve(REPO_ROOT, "crates/canvas-wasm/pkg/canvas_wasm.js");
const WASM_BIN_PATH = resolve(REPO_ROOT, "crates/canvas-wasm/pkg/canvas_wasm_bg.wasm");

interface StressNodeWire {
  kind: { type: string; source?: { blob?: string } };
}
interface StressSceneWire {
  board_id: string;
  nodes: StressNodeWire[];
  texts: { id: string; text: string }[];
}

interface WasmStressExports {
  default: (opts: { module_or_path: Uint8Array }) => Promise<unknown>;
  staticCallJson: (reqJson: string) => string;
  injectPngCicpChunk: (pngBytes: Uint8Array, primaries: number, transfer: number) => Uint8Array;
}

async function loadBuiltWasmIfPresent(): Promise<WasmStressExports | null> {
  if (!existsSync(WASM_JS_PATH) || !existsSync(WASM_BIN_PATH)) return null;
  const mod = (await import(pathToFileURL(WASM_JS_PATH).href)) as WasmStressExports;
  await mod.default({ module_or_path: readFileSync(WASM_BIN_PATH) });
  return mod;
}

void describe("dev-stress-board (virtual ephemeral benchmark)", () => {
  void it("maps virtual stress presets, board IDs, and titles deterministically", () => {
    assert.equal(boardIdForStressPreset("standard"), PERF_STRESS_BOARD_ID);
    assert.equal(boardIdForStressPreset("mega"), PERF_STRESS_MEGA_BOARD_ID);
    assert.equal(getStressPresetForBoardId(PERF_STRESS_BOARD_ID), "standard");
    assert.equal(getStressPresetForBoardId(PERF_STRESS_MEGA_BOARD_ID), "mega");
    assert.equal(isVirtualStressBoardId(PERF_STRESS_MEGA_BOARD_ID), true);
    assert.equal(isVirtualStressBoardId("home"), false);
    assert.ok(getVirtualStressBoardTitle(PERF_STRESS_MEGA_BOARD_ID)?.includes("10x"));
  });

  void it("matches Rust WASM 4-zone stress scene counts and HDR PQ/cICP encoding when WASM pkg is built", async () => {
    const wasm = await loadBuiltWasmIfPresent();
    if (!wasm) return;

    const sdr0 = "a".repeat(64);
    const sdr1 = "b".repeat(64);
    const hdr = "c".repeat(64);
    const hashesJson = JSON.stringify([sdr0, sdr1, hdr]);

    const call = <T>(op: string, args: Record<string, unknown>): T =>
      JSON.parse(wasm.staticCallJson(JSON.stringify({ op, ...args }))) as T;

    const scene = call<StressSceneWire>("build_dev_stress_scene", {
      preset: "standard",
      blob_hashes_json: hashesJson,
    });
    assert.equal(scene.texts.length, 72);
    assert.equal(scene.nodes.length, 4 + 72 + 8 + 60 + 24 + 4);
    const media = scene.nodes.filter((n) => n.kind.type === "media");
    assert.equal(media.length, 8);
    assert.equal(media.filter((n) => n.kind.source?.blob === hdr).length, 2);
    assert.equal(scene.nodes.filter((n) => n.kind.type === "widget").length, 4);

    const mega = call<StressSceneWire>("build_dev_stress_scene", {
      preset: "mega",
      blob_hashes_json: hashesJson,
    });
    assert.equal(mega.texts.length, 576);
    assert.equal(mega.nodes.length, 4 + 576 + 24 + 300 + 160 + 8);
    const megaMedia = mega.nodes.filter((n) => n.kind.type === "media");
    assert.equal(megaMedia.length, 24);
    assert.equal(megaMedia.filter((n) => n.kind.source?.blob === hdr).length, 6);
    assert.equal(mega.nodes.filter((n) => n.kind.type === "ink").length, 300);
    assert.equal(mega.nodes.filter((n) => n.kind.type === "connector").length, 160);
    assert.equal(mega.nodes.filter((n) => n.kind.type === "widget").length, 8);

    const pq = (sdrMult: number) => call<number>("pq_byte_from_sdr_mult", { sdr_mult: sdrMult });
    assert.equal(pq(1.0), 148);
    assert.ok(pq(0.5) < pq(1.0));
    assert.ok(pq(1.0) < pq(2.0));
    assert.ok(pq(2.0) < pq(4.0));

    const minimalPng = new Uint8Array(8 + 25 + 12);
    minimalPng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    minimalPng.set([0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52], 8);
    minimalPng.set([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44], 33);

    const hdrPng = wasm.injectPngCicpChunk(minimalPng, 12, 16);
    assert.equal(hdrPng.byteLength, minimalPng.byteLength + 16);
    assert.deepEqual(inspectImageColorCapabilities(hdrPng, "image/png"), {
      isHdrOrWideGamut: true,
      reason: "png-cicp",
    });
    assert.deepEqual(parseCicpColor(hdrPng, "image/png"), {
      primaries: 12,
      transfer: 16,
      fullRange: true,
    });
  });

  void it("hydrates bridge in-memory via bridge.buildDevStressScene without touching server and drains outbox", async () => {
    const snapshots: string[] = [];
    const splices: string[] = [];
    const builtCalls: { preset: string; count: number }[] = [];
    let drained = 0;
    let status = "";
    let updates = 0;
    const sampleNodes = Array.from({ length: 164 }, (_, i) => ({ id: `n-${i}` }));
    const sampleTexts = Array.from({ length: 72 }, (_, i) => ({ id: `vstress-card-${i}`, text: `Card #${i + 1}` }));
    const bridge = {
      buildDevStressScene: (preset: string, blobHashes: readonly string[]) => {
        builtCalls.push({ preset, count: blobHashes.length });
        return { nodes: sampleNodes, texts: sampleTexts };
      },
      receiveSyncMsg: (raw: string) => {
        snapshots.push(raw);
        return true;
      },
      drainSyncOutbox: () => {
        drained++;
        return [];
      },
      canvas: {
        callJson: (raw: string) => {
          const req = JSON.parse(raw) as { op: string; node_id?: string };
          if (req.op === "apply_text_splice" && req.node_id) splices.push(req.node_id);
          return "true";
        },
      },
    } as unknown as CanvasBridge;

    const sync = createVirtualStressSync(bridge, {
      onStatusChange: (s) => (status = s),
      onRemoteUpdate: () => updates++,
    });
    sync.start();
    for (let i = 0; i < 4; i++) await Promise.resolve();

    assert.deepEqual(builtCalls, [{ preset: "standard", count: 0 }]);
    assert.equal(snapshots.length, 1);
    const parsed = JSON.parse(snapshots[0] ?? "{}") as { type: string; board_id: string; nodes: unknown[] };
    assert.equal(parsed.type, "snapshot");
    assert.equal(parsed.board_id, PERF_STRESS_BOARD_ID);
    assert.equal(parsed.nodes.length, 164);
    assert.equal(splices.length, 72);
    assert.equal(drained, 1);
    assert.equal(status, "online");
    assert.equal(updates, 1);
    sync.flushOutbox();
    assert.equal(drained, 2);
    sync.dispose();
  });
});
