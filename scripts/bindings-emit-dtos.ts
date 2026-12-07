import { readFileSync } from "node:fs";
import { resolve } from "node:path";

interface DtoEnumSpec {
  readonly name: string;
  readonly swiftName?: string;
  readonly ts?: boolean;
  readonly tsExport?: boolean;
  readonly swift?: boolean;
  readonly cases: readonly string[];
}

interface DtoFieldSpec {
  readonly name: string;
  readonly ty?: string;
  readonly tsTy?: string;
  readonly swiftTy?: string;
  readonly optional?: boolean;
  readonly tsOptional?: boolean;
  readonly nullable?: boolean;
  readonly swiftDefault?: string;
}

interface DtoStructSpec {
  readonly name: string;
  readonly swiftName?: string;
  readonly swiftHashable?: boolean;
  readonly swiftId?: string;
  readonly ts?: boolean;
  readonly tsExport?: boolean;
  readonly fields: readonly DtoFieldSpec[];
}

interface DtoGroupSpec {
  readonly tsHeader: string;
  readonly swiftHeader: string;
  readonly enums: readonly DtoEnumSpec[];
  readonly structs: readonly DtoStructSpec[];
}

export interface DtoManifest {
  readonly groups: Readonly<Record<string, DtoGroupSpec>>;
}

const BANNER =
  "// AUTO-GENERATED from crates/canvas-client/dtos.json by scripts/gen-canvas-bindings.ts.\n// Do not edit manually; run `node scripts/gen-canvas-bindings.ts`.\n";

const TS_PRIMITIVES: Readonly<Record<string, string>> = {
  string: "string",
  bool: "boolean",
  f32: "number",
  f64: "number",
  int: "number",
  u8: "number",
  u32: "number",
  u64: "number",
  i64: "number",
};

const SWIFT_PRIMITIVES: Readonly<Record<string, string>> = {
  string: "String",
  bool: "Bool",
  f32: "Float",
  f64: "Double",
  int: "Int",
  u8: "UInt8",
  u32: "UInt32",
  u64: "UInt64",
  i64: "Int64",
};

export function loadDtoManifest(repoRoot: string): DtoManifest {
  const raw = readFileSync(resolve(repoRoot, "crates/canvas-client/dtos.json"), "utf8");
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || !("groups" in parsed)) {
    throw new Error("Invalid crates/canvas-client/dtos.json manifest");
  }
  return parsed as DtoManifest;
}

function buildSwiftNameMap(groups: readonly DtoGroupSpec[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const group of groups) {
    for (const e of group.enums) map.set(e.name, e.swiftName ?? e.name);
    for (const s of group.structs) map.set(s.name, s.swiftName ?? s.name);
  }
  return map;
}

function resolveTsBase(field: DtoFieldSpec): string {
  if (field.tsTy) return field.tsTy;
  const raw = field.ty ?? "unknown";
  if (raw.endsWith("[]")) {
    const inner = raw.slice(0, -2);
    return `${TS_PRIMITIVES[inner] ?? inner}[]`;
  }
  return TS_PRIMITIVES[raw] ?? raw;
}

function resolveTsFieldType(field: DtoFieldSpec): string {
  const base = resolveTsBase(field);
  const opt = (field.optional ?? false) || (field.tsOptional ?? false);
  if (field.nullable && opt) return `${base} | null | undefined`;
  if (field.nullable) return `${base} | null`;
  if (opt) return `${base} | undefined`;
  return base;
}

function resolveSwiftBase(field: DtoFieldSpec, names: ReadonlyMap<string, string>): string {
  if (field.swiftTy) return field.swiftTy;
  const raw = field.ty ?? "String";
  if (raw.endsWith("[]")) {
    const inner = raw.slice(0, -2);
    return `[${SWIFT_PRIMITIVES[inner] ?? names.get(inner) ?? inner}]`;
  }
  return SWIFT_PRIMITIVES[raw] ?? names.get(raw) ?? raw;
}

function isSwiftOptional(field: DtoFieldSpec): boolean {
  if (field.nullable) return true;
  return Boolean(field.optional && (field.swiftDefault === undefined || field.swiftDefault === "nil"));
}

function emitTsStruct(s: DtoStructSpec): string {
  const exp = s.tsExport === false ? "" : "export ";
  const lines = [`${exp}interface ${s.name} {`];
  for (const f of s.fields) {
    const q = (f.optional ?? false) || (f.tsOptional ?? false) ? "?" : "";
    lines.push(`  ${f.name}${q}: ${resolveTsFieldType(f)};`);
  }
  lines.push("}");
  return lines.join("\n");
}

export function emitTsDtos(group: DtoGroupSpec): string {
  const chunks: string[] = [BANNER.trimEnd()];
  if (group.tsHeader.trim()) chunks.push(group.tsHeader.trimEnd());
  for (const e of group.enums) {
    if (e.ts === false) continue;
    const exp = e.tsExport === false ? "" : "export ";
    const union = e.cases.map((c) => `"${c}"`).join(" | ");
    chunks.push(`${exp}type ${e.name} = ${union};`);
  }
  for (const s of group.structs) {
    if (s.ts === false) continue;
    chunks.push(emitTsStruct(s));
  }
  return `${chunks.join("\n\n")}\n`;
}

function emitSwiftDecodeLines(s: DtoStructSpec, names: ReadonlyMap<string, string>): string[] {
  const keys = s.fields.map((f) => f.name).join(", ");
  const lines = [
    `  enum CodingKeys: String, CodingKey { case ${keys} }`,
    `  init(${s.fields
      .map((f) => {
        const ty = resolveSwiftBase(f, names) + (isSwiftOptional(f) ? "?" : "");
        const def = f.swiftDefault !== undefined ? ` = ${f.swiftDefault}` : isSwiftOptional(f) ? " = nil" : "";
        return `${f.name}: ${ty}${def}`;
      })
      .join(", ")}) {`,
    ...s.fields.map((f) => `    self.${f.name} = ${f.name}`),
    "  }",
    "  init(from decoder: Decoder) throws {",
    "    let c = try decoder.container(keyedBy: CodingKeys.self)",
  ];
  for (const f of s.fields) {
    const base = resolveSwiftBase(f, names);
    if (f.swiftDefault !== undefined && f.swiftDefault !== "nil") {
      lines.push(`    ${f.name} = try c.decodeIfPresent(${base}.self, forKey: .${f.name}) ?? ${f.swiftDefault}`);
    } else if (isSwiftOptional(f)) {
      lines.push(`    ${f.name} = try c.decodeIfPresent(${base}.self, forKey: .${f.name})`);
    } else {
      lines.push(`    ${f.name} = try c.decode(${base}.self, forKey: .${f.name})`);
    }
  }
  lines.push("  }");
  return lines;
}

function formatSwiftField(f: DtoFieldSpec, names: ReadonlyMap<string, string>): string {
  const ty = resolveSwiftBase(f, names) + (isSwiftOptional(f) ? "?" : "");
  const kw = f.swiftDefault !== undefined ? "var" : "let";
  const def = f.swiftDefault !== undefined ? ` = ${f.swiftDefault}` : "";
  return `  ${kw} ${f.name}: ${ty}${def}`;
}

function emitSwiftStruct(s: DtoStructSpec, names: ReadonlyMap<string, string>): string {
  const swiftName = s.swiftName ?? s.name;
  const protos = [
    "Codable",
    "Equatable",
    ...(s.swiftHashable ? ["Hashable"] : []),
    ...(s.swiftId ? ["Identifiable"] : []),
    "Sendable",
  ];
  const needsCustomDecode = s.fields.some((f) => f.swiftDefault !== undefined && f.swiftDefault !== "nil");
  const lines = [`struct ${swiftName}: ${protos.join(", ")} {`, ...s.fields.map((f) => formatSwiftField(f, names))];
  if (s.swiftId && s.swiftId !== "id") lines.push(`  var id: String { ${s.swiftId} }`);
  if (needsCustomDecode) lines.push(...emitSwiftDecodeLines(s, names));
  lines.push("}");
  return lines.join("\n");
}

export function emitSwiftDtos(group: DtoGroupSpec, allGroups: readonly DtoGroupSpec[] = [group]): string {
  const names = buildSwiftNameMap(allGroups);
  const chunks: string[] = [BANNER.trimEnd()];
  if (group.swiftHeader.trim()) chunks.push(group.swiftHeader.trimEnd());
  for (const e of group.enums) {
    if (!e.swift) continue;
    const swiftName = e.swiftName ?? e.name;
    const cases = e.cases.map((c) => `  case ${c}`).join("\n");
    chunks.push(`enum ${swiftName}: String, Codable, Equatable, Sendable {\n${cases}\n}`);
  }
  for (const s of group.structs) {
    chunks.push(emitSwiftStruct(s, names));
  }
  return `${chunks.join("\n\n")}\n`;
}
