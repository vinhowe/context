import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export type ArgTy = "bool" | "u8" | "u32" | "u64" | "usize" | "f32" | "f64" | "str" | "bytes" | "f64_slice";

export type RetTy =
  | "void"
  | "bool"
  | "u8"
  | "u32"
  | "u64"
  | "usize"
  | "f32"
  | "f64"
  | "opt_str"
  | "json"
  | "bytes"
  | "opt_bytes"
  | "result_bool"
  | "result_bytes";

export interface ArgSpec {
  readonly name: string;
  readonly ty: ArgTy;
}

export interface StaticSpec {
  readonly name: string;
  readonly js: string;
  readonly args: readonly ArgSpec[];
  readonly ret: RetTy;
  readonly fallback?: string;
  readonly body: string;
  readonly ffi: boolean;
  readonly wasm: boolean;
  readonly swift?: boolean;
}

export interface TargetMethodSpec {
  readonly js?: string;
  readonly mut?: boolean;
  readonly args: readonly ArgSpec[];
  readonly ret: RetTy;
  readonly fallback?: string;
  readonly body: string;
}

interface MethodEntry {
  readonly name: string;
  readonly shared?: TargetMethodSpec;
  readonly ffi?: TargetMethodSpec;
  readonly wasm?: TargetMethodSpec;
}

export type CStructFieldTy =
  "bool" | "u8" | "u32" | "u64" | "usize" | "f32" | "f64" | "const_f32_ptr" | "const_u32_ptr";

interface CStructFieldSpec {
  readonly name: string;
  readonly ty: CStructFieldTy;
  readonly default?: string;
}

export interface CStructSpec {
  readonly name: string;
  readonly doc?: string;
  readonly fields: readonly CStructFieldSpec[];
}

export interface BindingsManifest {
  readonly structs?: readonly CStructSpec[];
  readonly statics: readonly StaticSpec[];
  readonly methods: readonly MethodEntry[];
}

export function snakeToCamel(s: string): string {
  return s.replace(/_([a-z0-9])/g, (_, ch: string) => ch.toUpperCase());
}

export function loadBindingsManifest(repoRoot: string): BindingsManifest {
  const raw = readFileSync(resolve(repoRoot, "crates/canvas-client/bindings.json"), "utf8");
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || !("statics" in parsed) || !("methods" in parsed)) {
    throw new Error("Invalid crates/canvas-client/bindings.json manifest");
  }
  return parsed as BindingsManifest;
}
