import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export type ArgTy =
  | "bool"
  | "u8"
  | "u32"
  | "u64"
  | "usize"
  | "f32"
  | "f64"
  | "str"
  | "str_lossy"
  | "opt_str"
  | "opt_u32"
  | "bytes"
  | "f64_slice";

export type RetTy =
  | "void"
  | "bool"
  | "u8"
  | "u32"
  | "u64"
  | "usize"
  | "f32"
  | "f64"
  | "str"
  | "opt_str"
  | "json"
  | "bytes"
  | "opt_bytes"
  | "result_void"
  | "result_bool"
  | "result_str"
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
  readonly renameArgs?: Readonly<Record<string, string>>;
}

interface MethodEntry {
  readonly name: string;
  readonly shared?: TargetMethodSpec;
  readonly ffi?: TargetMethodSpec;
  readonly wasm?: TargetMethodSpec;
}

export interface BindingsManifest {
  readonly statics: readonly StaticSpec[];
  readonly methods: readonly MethodEntry[];
}

export function snakeToCamel(s: string): string {
  return s.replace(/_([a-z0-9])/g, (_, ch: string) => ch.toUpperCase());
}

export function resolveArgVar(arg: ArgSpec, spec: { renameArgs?: Readonly<Record<string, string>> }): string {
  return spec.renameArgs?.[arg.name] ?? arg.name;
}

export function loadBindingsManifest(repoRoot: string): BindingsManifest {
  const raw = readFileSync(resolve(repoRoot, "crates/canvas-client/bindings.json"), "utf8");
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || !("statics" in parsed) || !("methods" in parsed)) {
    throw new Error("Invalid crates/canvas-client/bindings.json manifest");
  }
  return parsed as BindingsManifest;
}
