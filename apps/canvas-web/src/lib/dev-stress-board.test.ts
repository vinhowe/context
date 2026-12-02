import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  boardIdForStressPreset,
  buildVirtualStressScene,
  createVirtualStressSync,
  getStressPresetForBoardId,
  getVirtualStressBoardTitle,
  injectPngCicpChunk,
  isVirtualStressBoardId,
  PERF_STRESS_BOARD_ID,
  PERF_STRESS_MEGA_BOARD_ID,
  pqByteFromSdrMult,
} from "./dev-stress-board.ts";
import { parseCicpColor } from "./media/gain-map.ts";
import { inspectImageColorCapabilities } from "./media/hdr-image.ts";
import type { CanvasBridge } from "./wasm/bridge.ts";

void describe("dev-stress-board (virtual ephemeral benchmark)", () => {
  void it("builds deterministic 4-zone scene with cards, 6 SDR + 2 HDR media, ink, connectors, and widgets", () => {
    const sdr0 = "a".repeat(64);
    const sdr1 = "b".repeat(64);
    const hdr = "c".repeat(64);
    const scene = buildVirtualStressScene([sdr0, sdr1, hdr]);
    assert.equal(scene.texts.length, 72);
    assert.equal(scene.nodes.length, 4 + 72 + 8 + 60 + 24 + 4);
    const media = scene.nodes.filter((n) => n.kind.type === "media");
    assert.equal(media.length, 8);
    const hdrNodes = media.filter((n) => (n.kind.source as { blob?: string } | undefined)?.blob === hdr);
    assert.equal(hdrNodes.length, 2);
    assert.equal(scene.nodes.filter((n) => n.kind.type === "widget").length, 4);

    const mega = buildVirtualStressScene([sdr0, sdr1, hdr], "mega");
    assert.equal(mega.texts.length, 576);
    assert.equal(mega.nodes.length, 4 + 576 + 24 + 300 + 160 + 8);
    const megaMedia = mega.nodes.filter((n) => n.kind.type === "media");
    assert.equal(megaMedia.length, 24);
    assert.equal(megaMedia.filter((n) => (n.kind.source as { blob?: string } | undefined)?.blob === hdr).length, 6);
    assert.equal(mega.nodes.filter((n) => n.kind.type === "ink").length, 300);
    assert.equal(mega.nodes.filter((n) => n.kind.type === "connector").length, 160);
    assert.equal(mega.nodes.filter((n) => n.kind.type === "widget").length, 8);

    assert.equal(boardIdForStressPreset("standard"), PERF_STRESS_BOARD_ID);
    assert.equal(boardIdForStressPreset("mega"), PERF_STRESS_MEGA_BOARD_ID);
    assert.equal(getStressPresetForBoardId(PERF_STRESS_MEGA_BOARD_ID), "mega");
    assert.equal(isVirtualStressBoardId(PERF_STRESS_MEGA_BOARD_ID), true);
    assert.equal(isVirtualStressBoardId("home"), false);
    assert.ok(getVirtualStressBoardTitle(PERF_STRESS_MEGA_BOARD_ID)?.includes("10x"));
  });

  void it("encodes ST 2084 PQ luminance codes and splices a valid Display P3 PQ cICP chunk into PNG bytes", () => {
    assert.equal(pqByteFromSdrMult(1.0), 148);
    assert.ok(pqByteFromSdrMult(0.5) < pqByteFromSdrMult(1.0));
    assert.ok(pqByteFromSdrMult(1.0) < pqByteFromSdrMult(2.0));
    assert.ok(pqByteFromSdrMult(2.0) < pqByteFromSdrMult(4.0));

    // Minimal PNG: 8-byte sig + 25-byte IHDR + 12-byte IEND
    const minimalPng = new Uint8Array(8 + 25 + 12);
    minimalPng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    minimalPng.set([0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52], 8);
    minimalPng.set([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44], 33);

    const hdrPng = injectPngCicpChunk(minimalPng, 12, 16);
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

  void it("hydrates bridge in-memory without touching server and drains outbox", async () => {
    const snapshots: string[] = [];
    const splices: string[] = [];
    let drained = 0;
    let status = "";
    let updates = 0;
    const bridge = {
      receiveSyncMsg: (raw: string) => {
        snapshots.push(raw);
        return true;
      },
      drainSyncOutbox: () => {
        drained++;
        return [];
      },
      canvas: {
        applyTextSplice: (id: string) => {
          splices.push(id);
          return true;
        },
      },
    } as unknown as CanvasBridge;

    const sync = createVirtualStressSync(bridge, {
      onStatusChange: (s) => (status = s),
      onRemoteUpdate: () => updates++,
    });
    sync.start();
    for (let i = 0; i < 4; i++) await Promise.resolve();

    assert.equal(snapshots.length, 1);
    const parsed = JSON.parse(snapshots[0] ?? "{}") as { type: string; board_id: string; nodes: unknown[] };
    assert.equal(parsed.type, "snapshot");
    assert.equal(parsed.board_id, PERF_STRESS_BOARD_ID);
    assert.equal(parsed.nodes.length, 4 + 72 + 60 + 24 + 4);
    assert.equal(splices.length, 72);
    assert.equal(drained, 1);
    assert.equal(status, "online");
    assert.equal(updates, 1);
    sync.flushOutbox();
    assert.equal(drained, 2);
    sync.dispose();
  });
});
