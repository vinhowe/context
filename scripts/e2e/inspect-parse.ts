import { resolve } from "node:path";
import type { CanvasViewportInspection } from "../../apps/canvas-web/src/lib/wasm/generated-inspect-dtos.ts";
import { loadDtoManifest } from "../bindings-emit-dtos.ts";

export type { CanvasViewportInspection };
export type InspectCard = CanvasViewportInspection["cards"][number];
export type InspectCardRun = InspectCard["runs"][number];
export type InspectSection = CanvasViewportInspection["sections"][number];
export type InspectConnector = CanvasViewportInspection["connectors"][number];
export type InspectSelection = CanvasViewportInspection["selection"];
export type InspectConnectorHandle = InspectSelection["connectorHandles"][number];

export interface InspectBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

interface FieldSpec {
  readonly name: string;
  readonly ty?: string;
  readonly optional?: boolean;
  readonly nullable?: boolean;
}

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const INSPECT_STRUCTS: ReadonlyMap<string, readonly FieldSpec[]> = new Map(
  (loadDtoManifest(REPO_ROOT).groups.inspect?.structs ?? []).map((s) => [s.name, s.fields]),
);
const NUM_TYPES = new Set(["f32", "f64", "int", "u8", "u32", "u64", "i64"]);
const DEFAULT_EMPTY_ARRAY_STRUCTS = new Set(["SelectionInspection"]);

const singular = (name: string): string => (name.endsWith("s") ? name.slice(0, -1) : name);

function parsePrimitive(v: unknown, ty: string, label: string): unknown {
  if (ty === "bool") {
    if (typeof v !== "boolean") throw new Error(`Expected boolean for ${label}, got ${typeof v}`);
    return v;
  }
  if (NUM_TYPES.has(ty)) {
    if (typeof v !== "number" || !Number.isFinite(v)) {
      throw new Error(`Expected finite number for ${label}, got ${String(v)}`);
    }
    return v;
  }
  if (typeof v !== "string") throw new Error(`Expected string for ${label}, got ${typeof v}`);
  return v;
}

function parseValue(v: unknown, ty: string, label: string, fieldName: string): unknown {
  if (ty.endsWith("[]")) {
    if (!Array.isArray(v)) throw new Error(`Expected array for ${label}, got ${typeof v}`);
    const inner = ty.slice(0, -2);
    const elemLabel = INSPECT_STRUCTS.has(inner) ? singular(fieldName) : singular(label);
    return v.map((item) => parseValue(item, inner, elemLabel, elemLabel));
  }
  return INSPECT_STRUCTS.has(ty) ? parseStruct(v, ty, label) : parsePrimitive(v, ty, label);
}

function parseField(
  raw: unknown,
  f: FieldSpec,
  structName: string,
  prefix: string,
): { present: boolean; value?: unknown } {
  const ty = f.ty ?? "string";
  if (raw === undefined || raw === null) {
    if (f.optional || f.nullable) return { present: false };
    if (ty.endsWith("[]") && DEFAULT_EMPTY_ARRAY_STRUCTS.has(structName)) return { present: true, value: [] };
  }
  return { present: true, value: parseValue(raw, ty, `${prefix}${f.name}`, f.name) };
}

function parseStruct(v: unknown, structName: string, label: string): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) {
    throw new Error(`Expected object for ${label}, got ${typeof v}`);
  }
  const rec = v as Record<string, unknown>;
  const fields = INSPECT_STRUCTS.get(structName);
  if (!fields) throw new Error(`Unknown inspect DTO schema: ${structName}`);
  const prefix = structName === "CanvasViewportInspection" ? "" : `${label}.`;
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    const res = parseField(rec[f.name], f, structName, prefix);
    if (res.present) out[f.name] = res.value;
  }
  return out;
}

export function parseViewportInspection(raw: unknown): CanvasViewportInspection {
  return parseStruct(
    raw,
    "CanvasViewportInspection",
    "CanvasViewportInspection",
  ) as unknown as CanvasViewportInspection;
}
