import {
  type ArgSpec,
  type ArgTy,
  type BindingsManifest,
  type RetTy,
  snakeToCamel,
  type StaticSpec,
  type TargetMethodSpec,
} from "./bindings-spec.ts";

const SWIFT_ARG_MAP: Record<ArgTy, string> = {
  bool: "Bool",
  u8: "UInt8",
  u32: "UInt32",
  u64: "UInt64",
  usize: "Int",
  f32: "Float",
  f64: "Double",
  str: "String",
  str_lossy: "String",
  opt_str: "String?",
  opt_u32: "UInt32?",
  bytes: "Data",
  f64_slice: "[Double]",
};

const SWIFT_RET_DEFAULT: Partial<Record<RetTy, string>> = {
  bool: "false",
  u8: "0",
  u32: "0",
  u64: "0",
  usize: "0",
  f32: "0",
  f64: "0",
  opt_str: "nil",
  bytes: "Data()",
  opt_bytes: "nil",
};

function swiftStringLiteral(raw: string): string {
  if (raw.includes('"') && !raw.includes('"#') && !raw.includes("\n") && !raw.includes("\r")) {
    return `#"${raw}"#`;
  }
  return JSON.stringify(raw);
}

const SWIFT_RET_TYPE_MAP: Partial<Record<RetTy, string>> = {
  bool: "Bool",
  u8: "UInt8",
  u32: "UInt32",
  u64: "UInt64",
  usize: "Int",
  f32: "Float",
  f64: "Double",
  opt_str: "String?",
  bytes: "Data",
  opt_bytes: "Data?",
  void: "Void",
};

type SwiftCallableSpec = Pick<StaticSpec | TargetMethodSpec, "args" | "ret" | "fallback">;

function swiftRetType(s: SwiftCallableSpec): string {
  if (s.ret === "json") return s.fallback === "null" ? "String?" : "String";
  return SWIFT_RET_TYPE_MAP[s.ret] ?? "Void";
}

function swiftFallbackExpr(s: SwiftCallableSpec): string {
  if (s.ret === "json") {
    return s.fallback === "null" ? "nil" : swiftStringLiteral(s.fallback ?? "{}");
  }
  if (s.ret === "bytes") {
    const firstBytes = s.args.find((a) => a.ty === "bytes");
    return firstBytes ? snakeToCamel(firstBytes.name) : "Data()";
  }
  return SWIFT_RET_DEFAULT[s.ret] ?? "()";
}

function swiftParamDecl(arg: ArgSpec, idx: number, total: number): string {
  const camel = snakeToCamel(arg.name);
  const unlabeled = (total === 1 && !arg.name.endsWith("_json")) || (idx === 0 && arg.ty === "bytes");
  const label = unlabeled ? `_ ${camel}` : camel;
  return `${label}: ${SWIFT_ARG_MAP[arg.ty]}`;
}

function buildCallExpr(s: StaticSpec): string {
  const cArgs: string[] = [];
  for (const arg of s.args) {
    const camel = snakeToCamel(arg.name);
    if (arg.ty === "str" || arg.ty === "str_lossy") cArgs.push(`${camel}Ptr`);
    else if (arg.ty === "bytes") cArgs.push(`${camel}Base`, `${camel}Buf.count`);
    else cArgs.push(camel);
  }
  if (s.ret === "bytes" || s.ret === "opt_bytes") cArgs.push("&outLen");
  return `canvas_${s.name}(${cArgs.join(", ")})`;
}

function wrapPointerScopes(args: readonly ArgSpec[], innerCall: string, indent: string): string[] {
  const scoped = args.filter((a) => a.ty === "str" || a.ty === "str_lossy" || a.ty === "bytes");
  if (scoped.length === 0) return [`${indent}${innerCall}`];
  const open: string[] = [];
  const close: string[] = [];
  let pad = indent;
  for (const arg of scoped) {
    const camel = snakeToCamel(arg.name);
    if (arg.ty === "bytes") {
      open.push(`${pad}${camel}.withUnsafeBytes { ${camel}Buf in`);
      open.push(
        `${pad}  guard let ${camel}Base = ${camel}Buf.bindMemory(to: UInt8.self).baseAddress else { return nil }`,
      );
      close.unshift(`${pad}}`);
    } else {
      open.push(`${pad}${camel}.withCString { ${camel}Ptr in`);
      close.unshift(`${pad}}`);
    }
    pad += "  ";
  }
  const needsReturn = scoped.some((a) => a.ty === "bytes");
  return [...open, `${pad}${needsReturn ? "return " : ""}${innerCall}`, ...close];
}

function emitSwiftBytesBody(s: StaticSpec, call: string): string[] {
  const wrapped = wrapPointerScopes(s.args, call, "    ");
  wrapped[0] = `    let ptr: UnsafeMutablePointer<UInt8>? = ${wrapped[0]?.trimStart() ?? ""}`;
  return [
    "    var outLen: Int = 0",
    ...wrapped,
    `    guard let ptr, outLen > 0 else { return ${swiftFallbackExpr(s)} }`,
    "    defer { canvas_free_bytes(ptr, outLen) }",
    "    return Data(bytes: ptr, count: outLen)",
  ];
}

function emitSwiftStringBody(s: StaticSpec, call: string, hasScopes: boolean): string[] {
  const suffix = s.ret === "json" && s.fallback !== "null" ? ` ?? ${swiftFallbackExpr(s)}` : "";
  if (!hasScopes) return [`    takeString(${call})${suffix}`];
  const wrapped = wrapPointerScopes(s.args, call, "    ");
  wrapped[0] = `    let cPtr = ${wrapped[0]?.trimStart() ?? ""}`;
  return [...wrapped, `    return takeString(cPtr)${suffix}`];
}

function emitSwiftValueBody(s: StaticSpec, call: string, hasScopes: boolean): string[] {
  if (!hasScopes) return [`    ${call}`];
  const wrapped = wrapPointerScopes(s.args, call, "    ");
  wrapped[0] = `    return ${wrapped[0]?.trimStart() ?? ""}`;
  return wrapped;
}

function emitSwiftStatic(s: StaticSpec): string[] {
  const params = s.args.map((a, i) => swiftParamDecl(a, i, s.args.length)).join(", ");
  const lines: string[] = [`  static func ${s.js}(${params}) -> ${swiftRetType(s)} {`];
  const strictStrs = s.args.filter((a) => a.ty === "str");
  if (strictStrs.length > 0) {
    const conds = strictStrs.map((a) => `!${snakeToCamel(a.name)}.utf8.contains(0)`).join(", ");
    lines.push(`    guard ${conds} else { return ${swiftFallbackExpr(s)} }`);
  }
  const call = buildCallExpr(s);
  const hasScopes = s.args.some((a) => a.ty === "str" || a.ty === "str_lossy" || a.ty === "bytes");
  if (s.ret === "bytes") lines.push(...emitSwiftBytesBody(s, call));
  else if (s.ret === "json" || s.ret === "opt_str") lines.push(...emitSwiftStringBody(s, call, hasScopes));
  else lines.push(...emitSwiftValueBody(s, call, hasScopes));
  lines.push("  }");
  return lines;
}

const SWIFT_HEADER = `// AUTO-GENERATED by scripts/gen-canvas-bindings.ts from crates/canvas-client/bindings.json.
// Do not edit by hand — run: node scripts/gen-canvas-bindings.ts
import Foundation

/// Safe Swift helpers over generated C-ABI functions in \`crates/canvas-ffi\` (\`canvas-client\`).
enum CanvasClientFFI {
  static func takeString(_ raw: UnsafeMutablePointer<CChar>?) -> String? {
    guard let ptr = raw else { return nil }
    defer { canvas_free_string(ptr) }
    return String(cString: ptr)
  }

  static func takeBytes(_ raw: UnsafeMutablePointer<UInt8>?, len: Int) -> Data? {
    guard let ptr = raw, len > 0 else { return nil }
    defer { canvas_free_bytes(ptr, len) }
    return Data(bytes: ptr, count: len)
  }

  static func decodeJSON<T: Decodable>(_ type: T.Type, from raw: UnsafeMutablePointer<CChar>?) -> T? {
    decodeJSON(type, from: takeString(raw))
  }

  static func decodeJSON<T: Decodable>(_ type: T.Type, from json: String?) -> T? {
    guard let json, let data = json.data(using: .utf8) else { return nil }
    return try? JSONDecoder().decode(type, from: data)
  }

  static func withC<R>(_ s: String, _ fb: @autoclosure () -> R, _ body: (UnsafePointer<CChar>) -> R) -> R {
    guard !s.utf8.contains(0) else { return fb() }
    return s.withCString(body)
  }

  static func withOptC<R>(_ s: String?, _ fb: @autoclosure () -> R, _ body: (UnsafePointer<CChar>?) -> R) -> R {
    guard let s else { return body(nil) }
    guard !s.utf8.contains(0) else { return fb() }
    return s.withCString(body)
  }

  static func withBytes<R>(_ d: Data, _ fb: @autoclosure () -> R, _ body: (UnsafePointer<UInt8>, Int) -> R) -> R {
    d.withUnsafeBytes { buf in
      guard let base = buf.bindMemory(to: UInt8.self).baseAddress else { return fb() }
      return body(base, buf.count)
    }
  }

  static func withDoubles<R>(_ v: [Double], _ fb: @autoclosure () -> R, _ body: (UnsafePointer<Double>, Int) -> R) -> R {
    v.withUnsafeBufferPointer { buf in
      guard let base = buf.baseAddress else { return fb() }
      return body(base, buf.count)
    }
  }`;

const SWIFT_TOOLBAR_HELPER = `  static func stepAndPackToolbarIcon(
    spring: UnsafeMutablePointer<Float>,
    slot: UnsafePointer<Float>,
    ptr: UnsafePointer<Float>,
    dt: Float,
    out: UnsafeMutablePointer<Float>
  ) -> Bool {
    canvas_toolbar3d_step_and_pack(spring, slot, ptr, dt, out)
  }`;

const SWIFT_HANDLE_HEADER = `/// Safe non-owning Swift view over a Rust \`CanvasHandle\` (\`crates/canvas-ffi\`).
struct CanvasHandleFFI {
  let raw: OpaquePointer

  init(_ raw: OpaquePointer) { self.raw = raw }
  static func create(boardId: String) -> OpaquePointer? { CanvasClientFFI.withC(boardId, nil) { canvas_create($0) } }
  static func destroy(_ handle: OpaquePointer) { canvas_destroy(handle) }
  var needsRedraw: Bool { canvas_needs_redraw(raw) }
  func takeNeedsRedraw() -> Bool { canvas_take_needs_redraw(raw) }
  func prepareFrame(viewportW: Double, viewportH: Double) -> CanvasFrameView { canvas_prepare_frame(raw, viewportW, viewportH) }`;

function isScopedArg(ty: ArgTy): boolean {
  return ty === "str" || ty === "str_lossy" || ty === "opt_str" || ty === "bytes" || ty === "f64_slice";
}

function buildMethodCArgs(args: readonly ArgSpec[], ret: RetTy): { cArgs: string[]; scoped: ArgSpec[] } {
  const cArgs: string[] = ["raw"];
  const scoped: ArgSpec[] = [];
  for (const arg of args) {
    if (isScopedArg(arg.ty)) {
      const idx = scoped.length;
      scoped.push(arg);
      if (arg.ty === "bytes" || arg.ty === "f64_slice") cArgs.push(`p${idx}`, `n${idx}`);
      else cArgs.push(`p${idx}`);
    } else {
      cArgs.push(snakeToCamel(arg.name));
    }
  }
  if (ret === "bytes" || ret === "opt_bytes") cArgs.push("&outLen");
  return { cArgs, scoped };
}

function formatMethodInnerExpr(call: string, spec: TargetMethodSpec): string {
  if (spec.ret === "opt_str") return `CanvasClientFFI.takeString(${call})`;
  if (spec.ret === "json") {
    const taken = `CanvasClientFFI.takeString(${call})`;
    return spec.fallback === "null" ? taken : `${taken} ?? ${swiftFallbackExpr(spec)}`;
  }
  if (spec.ret === "opt_bytes") return `CanvasClientFFI.takeBytes(${call}, len: outLen)`;
  if (spec.ret === "bytes") return `CanvasClientFFI.takeBytes(${call}, len: outLen) ?? ${swiftFallbackExpr(spec)}`;
  return call;
}

function wrapInlineScoped(scoped: readonly ArgSpec[], fb: string, inner: string): string {
  let expr = inner;
  for (let idx = scoped.length - 1; idx >= 0; idx--) {
    const arg = scoped[idx];
    if (!arg) continue;
    const camel = snakeToCamel(arg.name);
    if (arg.ty === "opt_str") expr = `CanvasClientFFI.withOptC(${camel}, ${fb}) { p${idx} in ${expr} }`;
    else if (arg.ty === "bytes") expr = `CanvasClientFFI.withBytes(${camel}, ${fb}) { p${idx}, n${idx} in ${expr} }`;
    else if (arg.ty === "f64_slice")
      expr = `CanvasClientFFI.withDoubles(${camel}, ${fb}) { p${idx}, n${idx} in ${expr} }`;
    else expr = `CanvasClientFFI.withC(${camel}, ${fb}) { p${idx} in ${expr} }`;
  }
  return expr;
}

function emitSwiftHandleMethod(name: string, spec: TargetMethodSpec): string {
  const swiftName = snakeToCamel(name);
  const params = spec.args.map((a, i) => swiftParamDecl(a, i, spec.args.length)).join(", ");
  const retSig = spec.ret === "void" ? "" : ` -> ${swiftRetType(spec)}`;
  const { cArgs, scoped } = buildMethodCArgs(spec.args, spec.ret);
  const call = `canvas_${name}(${cArgs.join(", ")})`;
  const inner = formatMethodInnerExpr(call, spec);
  const fb = swiftFallbackExpr(spec);
  const bodyExpr = wrapInlineScoped(scoped, fb, inner);
  const body = spec.ret === "bytes" || spec.ret === "opt_bytes" ? `var outLen = 0; return ${bodyExpr}` : bodyExpr;
  return `  func ${swiftName}(${params})${retSig} { ${body} }`;
}

export function emitSwiftFFI(manifest: BindingsManifest): string {
  const sections: string[] = [SWIFT_HEADER];
  for (const s of manifest.statics) {
    if (s.ffi && s.swift) {
      sections.push(emitSwiftStatic(s).join("\n"));
    }
  }
  sections.push(SWIFT_TOOLBAR_HELPER);
  const handleLines: string[] = [SWIFT_HANDLE_HEADER];
  for (const m of manifest.methods) {
    const spec = m.ffi ?? m.shared;
    if (spec) handleLines.push(emitSwiftHandleMethod(m.name, spec));
  }
  handleLines.push("}");
  return `${sections.join("\n\n")}\n}\n\n${handleLines.join("\n")}\n`;
}
