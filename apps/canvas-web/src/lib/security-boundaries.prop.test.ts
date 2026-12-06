import assert from "node:assert/strict";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import type { WasmCanvas as WasmCanvasType } from "$canvas-wasm";
import { MultiTouchTracker } from "./touch-gesture.ts";
import { canvasCall, canvasCallVoid } from "./wasm/client-delegates.ts";
import { isSafeImageDataUrl, parseWidgetPostMessage } from "./wasm/widget-types.ts";
import { sanitizeRestingWidgetHtml } from "./widget-srcdoc.ts";

interface WasmPkg {
  WasmCanvas: new (boardId: string) => WasmCanvasType;
}

const WASM_JS = resolve(import.meta.dirname, "../../../../crates/canvas-wasm/pkg/canvas_wasm.js");
const { WasmCanvas } = (await import(pathToFileURL(WASM_JS).href)) as WasmPkg;

/** Deterministic xorshift32 PRNG for reproducible property fuzzing under node:test. */
class Rng {
  private s: number;
  constructor(seed: number) {
    this.s = seed | 0 || 1;
  }
  nextU32(): number {
    let x = this.s;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.s = x;
    return x >>> 0;
  }
  int(min: number, max: number): number {
    return min + (this.nextU32() % (max - min + 1));
  }
  bool(): boolean {
    return (this.nextU32() & 1) === 1;
  }
  pick<T>(items: readonly T[]): T {
    return items[this.nextU32() % items.length]!;
  }
}

/** Shrink a failing array counterexample to a minimal reproduction before throwing. */
function checkSeqProperty<T>(name: string, runs: number, gen: (rng: Rng) => T[], prop: (seq: T[]) => void): void {
  const rng = new Rng(0x5eeda11);
  for (let i = 0; i < runs; i += 1) {
    const sample = gen(rng);
    try {
      prop(sample);
    } catch (err) {
      let minimal = sample;
      for (let len = 1; len < minimal.length; len += 1) {
        const prefix = minimal.slice(0, len);
        try {
          prop(prefix);
        } catch {
          minimal = prefix;
          break;
        }
      }
      for (let idx = minimal.length - 1; idx >= 0 && minimal.length > 1; idx -= 1) {
        const without = [...minimal.slice(0, idx), ...minimal.slice(idx + 1)];
        try {
          prop(without);
        } catch {
          minimal = without;
        }
      }
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(
        `${name} failed (run ${String(i)}), minimal counterexample (${String(minimal.length)} items): ${JSON.stringify(minimal)} -> ${msg}`,
      );
    }
  }
}

function decodeHtmlNumericEntities(raw: string): string {
  return raw
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    })
    .replace(/&#([0-9]+);?/g, (_, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    });
}

function compactLower(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const c = raw.charCodeAt(i);
    if (c > 0x20 && c !== 0x7f) out += raw[i]!.toLowerCase();
  }
  return out;
}

function assertSanitizedHtmlIsSafe(out: string): void {
  const lower = out.toLowerCase();
  assert.ok(
    !/<\s*\/?\s*(?:[a-z0-9_-]+:)?(script|noscript|iframe|object|embed|applet|frame|frameset|meta|base|link|svg|math|template|portal|form|foreignobject)\b/i.test(
      lower,
    ),
    `blocked tag survived: ${out}`,
  );
  assert.ok(
    !/[\s/"'](on[a-z0-9_-]+|srcdoc|formaction|xmlns(?::[a-z0-9_-]+)?)\s*=/i.test(lower),
    `dangerous attr survived: ${out}`,
  );
  const decoded = compactLower(decodeHtmlNumericEntities(out));
  for (const scheme of ["javascript:", "vbscript:", "data:text/html", "data:image/svg+xml"]) {
    assert.ok(!decoded.includes(scheme), `dangerous scheme ${scheme} survived: ${out}`);
  }
}

function makeAdversarialHtmlFragments(rng: Rng): string[] {
  const seps = [" ", "/", "\t", "\n", "\0", " / ", ""];
  const tags = [
    "script",
    "ScRiPt",
    "iframe",
    "svg",
    "math",
    "object",
    "embed",
    "meta",
    "form",
    "s:script",
    "x:foreignObject",
  ];
  const handlers = ["onerror", "onload", "onclick", "onmouseover", "srcdoc", "formaction", "xmlns:x"];
  const schemes = [
    "javascript:alert(1)",
    "java\tscript:alert(1)",
    "java\nscript:alert(1)",
    "java\0script:alert(1)",
    "&#106;avascript:alert(1)",
    "&#x6a;avascript:alert(1)",
    "vbscript:msgbox(1)",
    "data:text/html,<script>alert(1)</script>",
    "data:image/svg+xml,<svg onload=alert(1)>",
  ];
  const count = rng.int(1, 4);
  const out: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const kind = rng.int(0, 5);
    if (kind === 0) {
      const t = rng.pick(tags);
      out.push(`<${t}>alert(1)</${t}>`);
    } else if (kind === 1) {
      const sep = rng.pick(seps);
      const h = rng.pick(handlers);
      out.push(`<img${sep}src="x"${sep}${h}="alert(1)">`);
    } else if (kind === 2) {
      const sc = rng.pick(schemes);
      out.push(`<a href="${sc}">click</a>`);
    } else if (kind === 3) {
      // Nested tag reconstruction attack (> 16 levels possible)
      const depth = rng.int(2, 20);
      let s = "alert(1)";
      for (let d = 0; d < depth; d += 1) s = `<scr${s}ipt>`;
      out.push(s);
    } else if (kind === 4) {
      out.push(`<img/onerror=alert(1) src=x>`);
    } else {
      out.push("<p>safe text</p>");
    }
  }
  return out;
}

void describe("web canvas security boundary properties", () => {
  void it("sanitizeRestingWidgetHtml never allows scripts, handlers, SVG/XML namespaces, or executable URLs", () => {
    checkSeqProperty("sanitizeRestingWidgetHtml", 200, makeAdversarialHtmlFragments, (frags) => {
      const html = frags.join("");
      const clean = sanitizeRestingWidgetHtml(html);
      assertSanitizedHtmlIsSafe(clean);
      // Idempotence: sanitizing twice changes nothing.
      assert.equal(sanitizeRestingWidgetHtml(clean), clean);
    });
  });

  void it("isSafeImageDataUrl rejects adversarial SVG/script/namespace/non-image URLs and accepts clean rasters", () => {
    const badVectors = [
      "javascript:alert(1)",
      "vbscript:msgbox(1)",
      "data:text/html,<script>alert(1)</script>",
      "data:image/svg+xml,<svg><script>alert(1)</script></svg>",
      "data:image/svg+xml,<svg onload='alert(1)'/>",
      "data:image/svg+xml,<svg xmlns:s='http://www.w3.org/2000/svg'><s:script>alert(1)</s:script></svg>",
      "data:image/svg+xml,<svg><x:foreignObject><body/></x:foreignObject></svg>",
      "data:image/svg+xml,<svg><a href='javascript:alert(1)'><rect/></a></svg>",
      "data:image/svg+xml,<svg><animate onbegin='alert(1)'/></svg>",
      "data:image/svg+xml,<svg><use href='https://evil.example/a.svg#x'/></svg>",
      `data:image/svg+xml;base64,${Buffer.from("<svg onload=alert(1)></svg>").toString("base64")}`,
      `data:image/svg+xml;base64,${Buffer.from("<svg><script>alert(1)</script></svg>").toString("base64")}`,
      `data:image/svg+xml,${encodeURIComponent("<svg><script>alert(1)</script></svg>")}`,
      "data:image/png;base64,iVBORw0KGgo=\0<script>",
      "https://evil.example/image.png",
      "",
    ];
    for (const bad of badVectors) {
      assert.equal(isSafeImageDataUrl(bad), false, `expected unsafe URL to be rejected: ${bad}`);
    }

    const rng = new Rng(0x123456);
    const prefixes = [
      "data:image/svg+xml,",
      "data:image/svg+xml;charset=utf-8,",
      "data:image/svg+xml;base64,",
      "data:text/html,",
      "javascript:",
      "data:image/svg+xml\0,",
    ];
    const payloads = [
      "<svg onload=alert(1)>",
      "<svg><script>x</script></svg>",
      "<svg><foreignObject><body>x</body></foreignObject></svg>",
      "<svg xmlns:x='http://www.w3.org/2000/svg'><x:script>1</x:script></svg>",
      "<svg><set attributeName='onmouseover' to='alert(1)'/></svg>",
      "<svg><image href='javascript:alert(1)'/></svg>",
    ];
    for (let i = 0; i < 150; i += 1) {
      const pfx = rng.pick(prefixes);
      const body = rng.pick(payloads);
      const encoded = pfx.includes("base64")
        ? Buffer.from(body).toString("base64")
        : rng.bool()
          ? encodeURIComponent(body)
          : body;
      assert.equal(isSafeImageDataUrl(`${pfx}${encoded}`), false);
    }

    // Valid safe raster & clean SVG URLs must pass.
    assert.equal(isSafeImageDataUrl("data:image/png;base64,iVBORw0KGgo="), true);
    assert.equal(isSafeImageDataUrl("data:image/jpeg;base64,/9j/4AAQ"), true);
    assert.equal(isSafeImageDataUrl("data:image/webp;base64,UklGRh4AAABXRUJQ"), true);
    assert.equal(
      isSafeImageDataUrl(
        `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>')}`,
      ),
      true,
    );
  });

  function makeRandomPostMessage(rng: Rng, index: number): unknown {
    const types: unknown[] = ["ready", "widgetState", "state", "snapshot", "error", "navigate", "__proto__", 42, null];
    const dataUrls: unknown[] = [
      "data:image/png;base64,iVBORw0KGgo=",
      "javascript:alert(1)",
      "data:image/svg+xml,<svg><script>1</script></svg>",
      "data:image/svg+xml,<svg xmlns:s='http://www.w3.org/2000/svg'><s:script>1</s:script></svg>",
      123,
      null,
      "x".repeat(600_000),
    ];
    const states: unknown[] = ["{}", '{"n":1}', "{broken", "", null, { ok: true }, [1, 2], () => 1];
    if (index % 7 === 0) return rng.pick([null, undefined, "ready", 123, ["ready"]]);
    return {
      type: rng.pick(types),
      dataUrl: rng.pick(dataUrls),
      stateJson: rng.bool() ? rng.pick(states) : undefined,
      state: rng.bool() ? rng.pick(states) : undefined,
      summary: rng.bool() ? " summary " : 99,
      message: rng.bool() ? "boom" : null,
    };
  }

  void it("parseWidgetPostMessage never throws and never admits unsafe snapshots or invalid JSON state", () => {
    const rng = new Rng(0xabcdef);
    for (let i = 0; i < 200; i += 1) {
      const parsed = parseWidgetPostMessage(makeRandomPostMessage(rng, i));
      if (parsed === null) continue;
      if (parsed.type === "snapshot") assert.equal(isSafeImageDataUrl(parsed.dataUrl), true);
      if (parsed.type === "widgetState") assert.doesNotThrow(() => JSON.parse(parsed.stateJson));
      if (parsed.type === "error") assert.equal(typeof parsed.message, "string");
    }
  });
});

type TouchOp =
  | { kind: "down"; id: number; x: number; y: number }
  | { kind: "move"; id: number; x: number; y: number }
  | { kind: "end"; id: number }
  | { kind: "reset" };

function genCoord(rng: Rng): number {
  const mode = rng.int(0, 9);
  if (mode === 0) return Number.NaN;
  if (mode === 1) return Number.POSITIVE_INFINITY;
  if (mode === 2) return Number.NEGATIVE_INFINITY;
  return rng.int(-2000, 2000) * 0.5;
}

function genTouchOps(rng: Rng): TouchOp[] {
  const len = rng.int(1, 30);
  const ops: TouchOp[] = [];
  for (let i = 0; i < len; i += 1) {
    const k = rng.int(0, 10);
    const id = rng.int(0, 5);
    if (k <= 3) ops.push({ kind: "down", id, x: genCoord(rng), y: genCoord(rng) });
    else if (k <= 7) ops.push({ kind: "move", id, x: genCoord(rng), y: genCoord(rng) });
    else if (k <= 9) ops.push({ kind: "end", id });
    else ops.push({ kind: "reset" });
  }
  return ops;
}

function assertFiniteDelta(d: { dx: number; dy: number; anchorX: number; anchorY: number; scale: number }): void {
  assert.ok(Number.isFinite(d.dx), `non-finite dx: ${String(d.dx)}`);
  assert.ok(Number.isFinite(d.dy), `non-finite dy: ${String(d.dy)}`);
  assert.ok(Number.isFinite(d.anchorX), `non-finite anchorX: ${String(d.anchorX)}`);
  assert.ok(Number.isFinite(d.anchorY), `non-finite anchorY: ${String(d.anchorY)}`);
  assert.ok(Number.isFinite(d.scale) && d.scale >= 0.1 && d.scale <= 10, `bad scale: ${String(d.scale)}`);
}

function stepTouchDownOrMove(
  tracker: MultiTouchTracker,
  op: Extract<TouchOp, { kind: "down" | "move" }>,
  state: { active: Set<number>; latched: boolean },
): void {
  if (op.kind === "down") {
    const out = tracker.pointerDown(op.id, op.x, op.y);
    if (Number.isFinite(op.x) && Number.isFinite(op.y)) state.active.add(op.id);
    if (out === "enter_multi") state.latched = true;
    if (state.latched) assert.notEqual(out, "single");
    return;
  }
  const out = tracker.pointerMove(op.id, op.x, op.y);
  if (state.latched) assert.notEqual(out.kind, "single");
  if (out.kind === "transform") assertFiniteDelta(out.delta);
}

function stepTouchOp(tracker: MultiTouchTracker, op: TouchOp, state: { active: Set<number>; latched: boolean }): void {
  if (op.kind === "reset") {
    tracker.reset();
    state.active.clear();
    state.latched = false;
    assert.equal(tracker.hasActiveTouch(), false);
    return;
  }
  if (op.kind === "down" || op.kind === "move") {
    stepTouchDownOrMove(tracker, op, state);
    return;
  }
  const out = tracker.pointerEnd(op.id);
  state.active.delete(op.id);
  if (state.latched) assert.equal(out, "ignore");
  if (state.active.size === 0) state.latched = false;
}

void describe("multi-touch gesture and UTF-16/UTF-8 splice boundaries", () => {
  void it("MultiTouchTracker never leaks stuck touches or emits NaN/Inf deltas", () => {
    checkSeqProperty("MultiTouchTracker", 200, genTouchOps, (ops) => {
      const tracker = new MultiTouchTracker();
      const state = { active: new Set<number>(), latched: false };
      for (const op of ops) stepTouchOp(tracker, op, state);
      for (const id of [...state.active]) tracker.pointerEnd(id);
      assert.equal(tracker.hasActiveTouch(), false, "stuck touch remained after ending all active pointers");
    });
  });

  void it("WasmCanvas apply_text_splice preserves exact UTF-16/UTF-8 invariants across emoji and combining marks", () => {
    const canvas = new WasmCanvas("prop-utf16-wasm");
    try {
      const nodeId = canvasCall<string | null>(
        canvas,
        "create_card_centered",
        {
          viewport_w: 1280,
          viewport_h: 800,
          label: "Hi 🦀 e\u0301",
        },
        null,
      );
      assert.ok(typeof nodeId === "string" && nodeId.length > 0, "expected created card id");
      const inserts = ["", "a", "🦀", "👨‍👩‍👧‍👦", "🏳️‍🌈", "e\u0301", "你好\nمرحبا"];
      const rng = new Rng(0x77aa55);

      for (let i = 0; i < 120; i += 1) {
        const before = canvasCall<{ text: string } | null>(canvas, "active_edit_session", undefined, null)?.text ?? "";
        const start = rng.int(0, before.length + 4);
        const delLen = rng.int(0, 8);
        const insert = rng.pick(inserts);
        canvasCallVoid(canvas, "apply_text_splice", {
          node_id: nodeId,
          utf16_start: start,
          utf16_delete_len: delLen,
          insert_text: insert,
          next_caret: Math.min(start, before.length) + insert.length,
        });
        const after = canvasCall<{ text: string } | null>(canvas, "active_edit_session", undefined, null)?.text ?? "";
        const s = Math.min(start, before.length);
        const e = Math.min(s + delLen, before.length);
        const isLowSurrogate = (str: string, idx: number): boolean => {
          if (idx >= str.length) return false;
          const cu = str.charCodeAt(idx);
          return cu >= 0xdc00 && cu <= 0xdfff;
        };
        if (!isLowSurrogate(before, s) && !isLowSurrogate(before, e)) {
          assert.equal(after, `${before.slice(0, s)}${insert}${before.slice(e)}`);
        }
      }
      canvasCallVoid(canvas, "end_editing");
    } finally {
      canvas.free();
    }
  });
});
