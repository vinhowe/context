import { readFileSync } from "node:fs";
import { join } from "node:path";
import { assertNoBrowserErrors } from "./e2e-page-ops.ts";
import { assertOk, isNumber, type TestContext } from "./e2e-types.ts";

function readRepoFile(repoRoot: string, relPath: string): string {
  return readFileSync(join(repoRoot, relPath), "utf8");
}

function extractWasmCanvasClass(dts: string): string {
  const start = dts.indexOf("export class WasmCanvas {");
  if (start < 0) throw new Error("WasmCanvas class missing from canvas_wasm.d.ts");
  const end = dts.indexOf("\n}", start);
  return end < 0 ? dts.slice(start) : dts.slice(start, end + 2);
}

function assertWasmModsSig(repoRoot: string): void {
  const dts = extractWasmCanvasClass(readRepoFile(repoRoot, "crates/canvas-wasm/pkg/canvas_wasm.d.ts"));
  const downSig = /pointerDownUnified\(([^)]+)\)/.exec(dts)?.[1] ?? "";
  const moveSig = /pointerMoveUnifiedBatch\(([^)]+)\)/.exec(dts)?.[1] ?? "";
  assertOk(
    downSig.includes("mods: number") && !downSig.includes("shift: boolean"),
    `canvas_wasm.d.ts pointerDownUnified must take mods: number, got (${downSig})`,
  );
  assertOk(
    moveSig.includes("mods: number") && !moveSig.includes("shift: boolean"),
    `canvas_wasm.d.ts pointerMoveUnifiedBatch must take mods: number, got (${moveSig})`,
  );
}

function assertFfiModsSig(repoRoot: string): void {
  const header = readRepoFile(repoRoot, "crates/canvas-ffi/include/canvas_ffi.h");
  const ffiDown = /canvas_pointer_down_unified\s*\(([^)]+)\)/.exec(header)?.[1] ?? "";
  const ffiMove = /canvas_pointer_move_unified_batch\s*\(([^)]+)\)/.exec(header)?.[1] ?? "";
  assertOk(
    ffiDown.includes("uint8_t mods") && !ffiDown.includes("bool shift"),
    `canvas_ffi.h canvas_pointer_down_unified must take uint8_t mods, got (${ffiDown})`,
  );
  assertOk(
    ffiMove.includes("uint8_t mods") && !ffiMove.includes("bool shift"),
    `canvas_ffi.h canvas_pointer_move_unified_batch must take uint8_t mods, got (${ffiMove})`,
  );
}

export function assertModsContract(repoRoot: string): void {
  assertWasmModsSig(repoRoot);
  assertFfiModsSig(repoRoot);
}

export function assertWasmWidgetOcrExports(repoRoot: string): void {
  const cls = extractWasmCanvasClass(readRepoFile(repoRoot, "crates/canvas-wasm/pkg/canvas_wasm.d.ts"));
  assertOk(/widget/i.test(cls), "canvas_wasm.d.ts WasmCanvas missing additive widget exports");
  assertOk(/ocr/i.test(cls), "canvas_wasm.d.ts WasmCanvas missing additive OCR exports");
  const libRs = readRepoFile(repoRoot, "crates/canvas-wasm/src/lib.rs");
  assertOk(libRs.includes("catch_unwind"), "crates/canvas-wasm/src/lib.rs missing catch_unwind containment");
}

export function assertFfiWidgetOcrExports(repoRoot: string): void {
  const header = readRepoFile(repoRoot, "crates/canvas-ffi/include/canvas_ffi.h");
  assertOk(/canvas_[a-z0-9_]*widget[a-z0-9_]*\s*\(/i.test(header), "canvas_ffi.h missing widget C ABI exports");
  assertOk(/canvas_[a-z0-9_]*ocr[a-z0-9_]*\s*\(/i.test(header), "canvas_ffi.h missing OCR C ABI exports");
  const cAbi = readRepoFile(repoRoot, "crates/canvas-ffi/src/c_abi.rs");
  assertOk(
    cAbi.includes("with_handle") && cAbi.includes("catch_unwind"),
    "crates/canvas-ffi/src/c_abi.rs missing with_handle catch_unwind wrapper",
  );
}

export function assertFfiNullGuard(repoRoot: string): void {
  const cAbi = readRepoFile(repoRoot, "crates/canvas-ffi/src/c_abi.rs");
  assertOk(
    cAbi.includes("with_handle") && cAbi.includes("is_null()"),
    "crates/canvas-ffi/src/c_abi.rs missing null pointer guard",
  );
}

export async function runWasmInChrome<T>(ctx: TestContext, bodyJs: string, guard?: (v: unknown) => v is T): Promise<T> {
  const cdp = await ctx.openPage({ url: `${ctx.webUrl}/?board=wasm-probe-${Date.now()}` });
  try {
    const wasmUrl = `/@fs${ctx.repoRoot}/crates/canvas-wasm/pkg/canvas_wasm.js`;
    const expr = `(async () => {
      const mod = await import(${JSON.stringify(wasmUrl)});
      await mod.default();
      const canvas = new mod.WasmCanvas("wasm-probe");
      try {
        ${bodyJs}
      } finally {
        canvas.free();
      }
    })()`;
    const res = await cdp.evalJson<T>(expr, guard);
    assertNoBrowserErrors(cdp);
    return res;
  } finally {
    await cdp.close();
  }
}

function buildPerfSeedScript(): string {
  return `
    for (let i = 0; i < 15; i += 1) {
      canvas.dispatchJson(JSON.stringify({
        cmd: "create_node",
        node: {
          id: "w-" + i,
          parent: null,
          bounds: { x: (i % 5) * 320, y: Math.floor(i / 5) * 220, width: 280, height: 180 },
          rotation_rad: 0,
          z_order: "z-w-" + i,
          kind: { type: "widget", bundle_id: "ai-v1", title: "W" + i, html: "<p>hi</p>", state_json: "{}" }
        },
        agent_turn: null
      }));
    }
    for (let i = 0; i < 10; i += 1) {
      canvas.dispatchJson(JSON.stringify({
        cmd: "create_node",
        node: {
          id: "c-" + i,
          parent: null,
          bounds: { x: 0, y: 0, width: 100, height: 40 },
          rotation_rad: 0,
          z_order: "z-c-" + i,
          kind: {
            type: "connector",
            start: { kind: "bound", node_id: "w-" + i, anchor: [1, 0.5] },
            end: { kind: "bound", node_id: "w-" + ((i + 1) % 15), anchor: [0, 0.5] },
            color: { l: 0.7, c: 0.1, h: 250, a: 1 },
            stroke_width: 2,
            start_cap: "none",
            end_cap: "arrow"
          }
        },
        agent_turn: null
      }));
      canvas.dispatchJson(JSON.stringify({
        cmd: "create_node",
        node: {
          id: "k-" + i,
          parent: null,
          bounds: { x: 40, y: 40 + i * 30, width: 120, height: 24 },
          rotation_rad: 0,
          z_order: "z-k-" + i,
          kind: {
            type: "ink",
            origin: { x: 40, y: 40 + i * 30 },
            created_at_ms: 1700000000,
            color: { l: 0.7, c: 0.1, h: 250, a: 1 },
            base_width: 3,
            points: [{ dx: 20, dy: 4, dt_ms: 16, pressure: 0.5, tilt_x: 0, tilt_y: 0 }],
            ocr_text: "PerfOCR-" + i
          }
        },
        agent_turn: null
      }));
    }
  `;
}

export async function measurePrepareFrameMedianMs(ctx: TestContext): Promise<number> {
  const script = `
    ${buildPerfSeedScript()}
    if (canvas.nodeCount() < 35) throw new Error("Expected >= 35 synthetic nodes, got " + canvas.nodeCount());
    for (let i = 0; i < 10; i += 1) canvas.prepareFrame(1280, 800);
    const times = [];
    for (let i = 0; i < 50; i += 1) {
      const t0 = performance.now();
      canvas.prepareFrame(1280, 800);
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    return times[25];
  `;
  return runWasmInChrome<number>(ctx, script, isNumber);
}
