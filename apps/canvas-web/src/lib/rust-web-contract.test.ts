import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { extractAgentTurnFromSyncMsg } from "./agent-turn-state.ts";
import { IMAGE_FLAG_BORDER, IMAGE_FLAG_LOCKED, IMAGE_FLOATS_PER_QUAD } from "./gpu/image-shader.ts";
import { GLYPH_FLOATS_PER_INSTANCE, SLUG_FLOATS_PER_CURVE } from "./gpu/slug-shader.ts";
import { DRAW_OP_FLOATS, DRAW_OP_GLYPH, DRAW_OP_IMAGE, DRAW_OP_INK, DRAW_OP_RECT } from "./gpu/types.ts";
import { MOD_ALT, MOD_PRIMARY, MOD_SHIFT } from "./pointer-modifiers.ts";
import { staticCall } from "./wasm/client-delegates.ts";
import { isSafeImageDataUrl, parseWidgetPostMessage } from "./wasm/widget-types.ts";
import { buildWidgetSrcdoc, WIDGET_CSP } from "./widget-srcdoc.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(REPO_ROOT, relPath), "utf8");
}

function parseRustConstNumber(src: string, name: string): number {
  const match = new RegExp(`pub const ${name}:\\s*\\w+\\s*=\\s*([0-9_.]+);`).exec(src);
  assert.ok(match?.[1], `Missing Rust constant ${name}`);
  return Number(match[1].replaceAll("_", ""));
}

function parseWasmExportedJsNames(wasmRustSrc: string): Set<string> {
  const names = new Set<string>();
  const re = /#\[wasm_bindgen\([^\]]*js_name\s*=\s*([A-Za-z0-9_]+)[^\]]*\)\]/g;
  for (const m of wasmRustSrc.matchAll(re)) {
    if (m[1]) names.add(m[1]);
  }
  return names;
}

function parseEnvDtsWasmMethods(envDtsSrc: string): string[] {
  const classStart = envDtsSrc.indexOf("export class WasmCanvas {");
  assert.ok(classStart >= 0, "Missing WasmCanvas class in env.d.ts");
  const classEnd = envDtsSrc.indexOf("\n  }", classStart);
  assert.ok(classEnd > classStart, "Unterminated WasmCanvas class in env.d.ts");
  const body = envDtsSrc.slice(classStart, classEnd);
  const methods: string[] = [];
  for (const line of body.split("\n")) {
    const m = /^\s{4}([a-zA-Z][a-zA-Z0-9_]*)\??\(/.exec(line);
    const name = m?.[1];
    if (name && name !== "constructor" && name !== "free") methods.push(name);
  }
  return methods;
}

void describe("Rust <-> Web TS <-> iPad Swift cross-layer contracts", () => {
  void it("matches Rust GPU buffer strides, draw-op tags, and image flag bits exactly", () => {
    const frameRs = readRepoFile("crates/canvas-engine/src/frame.rs");
    const packMediaRs = readRepoFile("crates/canvas-engine/src/pack_media/mod.rs");

    assert.equal(GLYPH_FLOATS_PER_INSTANCE, parseRustConstNumber(frameRs, "GLYPH_FLOATS_PER_INSTANCE"));
    assert.equal(SLUG_FLOATS_PER_CURVE, parseRustConstNumber(frameRs, "SLUG_FLOATS_PER_CURVE"));
    assert.equal(IMAGE_FLOATS_PER_QUAD, parseRustConstNumber(frameRs, "IMAGE_FLOATS_PER_QUAD"));
    assert.equal(DRAW_OP_FLOATS, parseRustConstNumber(frameRs, "DRAW_OP_FLOATS"));
    assert.equal(DRAW_OP_RECT, parseRustConstNumber(frameRs, "DRAW_OP_RECT"));
    assert.equal(DRAW_OP_INK, parseRustConstNumber(frameRs, "DRAW_OP_INK"));
    assert.equal(DRAW_OP_GLYPH, parseRustConstNumber(frameRs, "DRAW_OP_GLYPH"));
    assert.equal(DRAW_OP_IMAGE, parseRustConstNumber(frameRs, "DRAW_OP_IMAGE"));
    assert.equal(IMAGE_FLAG_LOCKED, parseRustConstNumber(packMediaRs, "IMAGE_FLAG_LOCKED"));
    assert.equal(IMAGE_FLAG_BORDER, parseRustConstNumber(packMediaRs, "IMAGE_FLAG_BORDER"));
  });

  void it("matches Rust keymap modifier bitmask constants across Web and iPad", () => {
    const keymapRs = readRepoFile("crates/canvas-engine/src/keymap.rs");
    assert.equal(MOD_PRIMARY, parseRustConstNumber(keymapRs, "MOD_PRIMARY"));
    assert.equal(MOD_SHIFT, parseRustConstNumber(keymapRs, "MOD_SHIFT"));
    assert.equal(MOD_ALT, parseRustConstNumber(keymapRs, "MOD_ALT"));
  });

  void it("keeps every WasmCanvas method declared in env.d.ts backed by a real wasm_bindgen export", () => {
    const wasmDir = resolve(REPO_ROOT, "crates/canvas-wasm/src");
    const wasmRs = readdirSync(wasmDir)
      .filter((f) => f.endsWith(".rs"))
      .map((f) => readFileSync(resolve(wasmDir, f), "utf8"))
      .join("\n");
    const envDts = readRepoFile("apps/canvas-web/src/env.d.ts");
    const exported = parseWasmExportedJsNames(wasmRs);
    const declared = parseEnvDtsWasmMethods(envDts);
    assert.ok(declared.length > 50, `Expected >50 WasmCanvas declarations, saw ${declared.length}`);

    // Catch real drift: any method declared in env.d.ts must exist as a Rust js_name export
    // (explicitly allow simple camelCase=snake_case single-word exports like pan/zoom/undo/redo).
    const bareFnExports = new Set<string>();
    for (const m of wasmRs.matchAll(/pub fn ([a-z][a-z0-9_]*)\(/g)) {
      if (m[1]) bareFnExports.add(m[1]);
    }
    const missing = declared.filter((name) => !exported.has(name) && !bareFnExports.has(name));
    assert.deepEqual(missing, [], `env.d.ts declares WasmCanvas methods missing from Rust: ${missing.join(", ")}`);
  });

  void it("matches CANV1 binary snapshot MIME type across Rust, Web, and iPad", () => {
    const snapRs = readRepoFile("crates/canvas-sync/src/snapshot_bin.rs");
    const webHydrate = readRepoFile("apps/canvas-web/src/lib/sync-hydrate.ts");
    const ipadSync = readRepoFile("apps/canvas-ipad/Sources/CanvasSyncClient.swift");

    const rustMime = /pub const SNAPSHOT_BIN_MIME:\s*&str\s*=\s*"([^"]+)"/.exec(snapRs)?.[1];
    const webMime = /const SNAPSHOT_BIN_MIME\s*=\s*"([^"]+)"/.exec(webHydrate)?.[1];
    const ipadMime = /static let snapshotBinMime\s*=\s*"([^"]+)"/.exec(ipadSync)?.[1];

    assert.equal(rustMime, "application/vnd.canvas.snapshot+lz4");
    assert.equal(webMime, rustMime);
    assert.equal(ipadMime, rustMime);
  });

  void it("keeps sandboxed Widget CSP identical across Rust canvas-client, Web, and iPad delegate", () => {
    const rustWidgetDoc = readRepoFile("crates/canvas-client/src/widget_doc.rs");
    const ipadWidget = readRepoFile("apps/canvas-ipad/Sources/WidgetOverlayView.swift");
    const ipadSyncProto = readRepoFile("apps/canvas-ipad/Sources/CanvasSyncProtocol.swift");
    const rustCsp = /pub const WIDGET_CSP:\s*&str\s*=\s*"([^"]+)"/.exec(rustWidgetDoc)?.[1];
    assert.equal(rustCsp, WIDGET_CSP);
    assert.match(ipadWidget, /CanvasClientFFI\.staticCall\(\s*"build_widget_srcdoc"/);
    assert.match(ipadWidget, /CanvasClientFFI\.staticCall\(\s*"parse_widget_post_message"/);
    assert.match(ipadWidget, /CanvasClientFFI\.staticCall\(\s*"escape_valid_inline_state"/);
    assert.match(ipadSyncProto, /CanvasClientFFI\.staticCall\(\s*"classify_sync_close_code"/);
    assert.match(ipadSyncProto, /CanvasClientFFI\.staticCall\(\s*"extract_board_meta_title"/);

    assert.equal(isSafeImageDataUrl("data:image/png;base64,iVBORw0KGgo="), true);
    assert.equal(isSafeImageDataUrl("data:image/svg+xml;charset=utf-8,%3Csvg%3E%3C/svg%3E"), true);
    assert.equal(isSafeImageDataUrl("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="), false);
    assert.equal(isSafeImageDataUrl("data:text/html,<script>alert(1)</script>"), false);
    assert.equal(isSafeImageDataUrl("data:image/svg+xml,%253Cscript%253Ealert(1)%253C/script%253E"), false);
    assert.equal(isSafeImageDataUrl(`data:image/png;base64,${"A".repeat(512 * 1024 + 1)}`), false);

    assert.equal(parseWidgetPostMessage({ type: "widgetState", stateJson: "x".repeat(256 * 1024 + 1) }), null);
    assert.equal(parseWidgetPostMessage({ type: "widgetState", stateJson: JSON.stringify("é".repeat(150_000)) }), null);
    assert.equal(isSafeImageDataUrl(`data:image/svg+xml;charset=utf-8,${"é".repeat(300_000)}`), false);
    assert.deepEqual(parseWidgetPostMessage({ type: "widgetState", state: { n: 7 } }), {
      type: "widgetState",
      stateJson: '{"n":7}',
      summary: undefined,
    });
    assert.deepEqual(parseWidgetPostMessage({ type: "widgetState", state: { n: 7 }, summary: "ok" }), {
      type: "widgetState",
      stateJson: '{"n":7}',
      summary: "ok",
    });
  });

  void it("executes widget srcdoc, postMessage, snapshot safety, and sync protocol via preloaded Rust WASM", () => {
    const srcdocArgs = {
      widgetId: "w-parity",
      title: "<b>Chart</b>",
      html: "<div>ok</div>",
      stateJson: '{"x":"</script>"}',
      isDark: true,
      maxFps: 60,
    };
    const doc = buildWidgetSrcdoc(srcdocArgs);
    assert.ok(doc.includes("&lt;b&gt;Chart&lt;/b&gt;"));
    assert.ok(doc.includes("\\u003c/script\\u003e"));
    assert.ok(doc.includes('data-theme="dark"'));

    const lowFpsDoc = buildWidgetSrcdoc({ ...srcdocArgs, maxFps: 0.4 });
    assert.ok(lowFpsDoc.includes("1000/1-1.5"));
    const highFpsDoc = buildWidgetSrcdoc({ ...srcdocArgs, maxFps: 2000 });
    assert.ok(highFpsDoc.includes("1000/1000-1.5"));
    const shimmedDoc = buildWidgetSrcdoc({ ...srcdocArgs, shimCanvasCaptureScale: true });
    assert.ok(!doc.includes("function applyScale(c,rec,tw,th,cw,ch,cs)"));
    assert.ok(shimmedDoc.includes("function applyScale(c,rec,tw,th,cw,ch,cs)"));

    assert.deepEqual(parseWidgetPostMessage({ type: "state", state: { n: 7 }, summary: " ok " }), {
      type: "widgetState",
      stateJson: '{"n":7}',
      summary: "ok",
    });
    assert.deepEqual(parseWidgetPostMessage({ type: "state", state: { n: 7 } }), {
      type: "widgetState",
      stateJson: '{"n":7}',
      summary: undefined,
    });
    const emojiErr = parseWidgetPostMessage({ type: "error", message: `a${"🔥".repeat(250)}` });
    assert.equal(emojiErr?.type, "error");
    assert.ok(emojiErr.message.length <= 500);
    assert.deepEqual(parseWidgetPostMessage({ type: "ready", extra: 1n }), { type: "ready" });
    assert.equal(parseWidgetPostMessage({ type: "widgetState", stateJson: JSON.stringify("é".repeat(150_000)) }), null);
    assert.equal(parseWidgetPostMessage({ type: "snapshot", dataUrl: "data:text/html,<script>" }), null);
    assert.equal(isSafeImageDataUrl("data:image/png;base64,iVBORw0KGgo="), true);
    assert.equal(isSafeImageDataUrl("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="), false);
    assert.equal(isSafeImageDataUrl(`data:image/svg+xml;charset=utf-8,${"é".repeat(300_000)}`), false);
    assert.deepEqual(extractAgentTurnFromSyncMsg('{"type":"committed","ops":[{},{},{}],"agent_turn":"t-9"}'), {
      turnId: "t-9",
      opCount: 3,
    });
    assert.equal(
      staticCall<string | null>("extract_board_meta_title", { raw: '{"type":"board_meta","title":"  Notes  "}' }),
      "Notes",
    );
  });

  void it("aligns SyncServerMsg wire tags with extractAgentTurnFromSyncMsg", () => {
    const syncRs = readRepoFile("crates/canvas-schema/src/sync.rs");
    assert.match(syncRs, /enum SyncServerMsg/);
    assert.match(syncRs, /Committed\s*\{[\s\S]*agent_turn:\s*Option<AgentTurnId>/);
    assert.match(syncRs, /TextUpdate\s*\{[\s\S]*agent_turn:\s*Option<AgentTurnId>/);

    const committedRaw = JSON.stringify({
      type: "committed",
      server_seq: 12,
      op_id: { client: "ai", seq: 1 },
      ops: [
        { op: "remove", id: "n1" },
        { op: "remove", id: "n2" },
      ],
      agent_turn: "turn-42",
    });
    assert.deepEqual(extractAgentTurnFromSyncMsg(committedRaw), { turnId: "turn-42", opCount: 2 });

    const textRaw = JSON.stringify({
      type: "text_update",
      server_seq: 12,
      client_id: "ai",
      update_b64: "AQ==",
      agent_turn: "turn-43",
    });
    assert.deepEqual(extractAgentTurnFromSyncMsg(textRaw), { turnId: "turn-43", opCount: 1 });
  });
});
