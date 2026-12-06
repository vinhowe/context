// Pure, zero-dependency parser & serializer for `copy/catalog.toml` shared by CLI, Vite, Electron, and Web.
import type { CopyDecision, CopyStatus } from "./types.ts";

export interface CopyEntry {
  status: CopyStatus;
  template?: string | undefined;
  variants?: Record<string, string> | undefined;
}

export type CopyCatalog = Record<string, CopyEntry>;

function unescapeTomlString(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return JSON.parse(trimmed) as string;
  }
  return trimmed;
}

function matchSectionHeader(line: string): { id: string; inVariants: boolean } | null {
  const variantMatch = /^\[entries\."([^"]+)"\.variants\]$/.exec(line);
  if (variantMatch?.[1]) return { id: variantMatch[1], inVariants: true };
  const entryMatch = /^\[entries\."([^"]+)"\]$/.exec(line);
  return entryMatch?.[1] ? { id: entryMatch[1], inVariants: false } : null;
}

function applySectionLine(catalog: CopyCatalog, currentId: string, inVariants: boolean, line: string): void {
  const eq = line.indexOf("=");
  const entry = catalog[currentId];
  if (eq === -1 || !entry) return;
  const key = line.slice(0, eq).trim();
  const val = unescapeTomlString(line.slice(eq + 1));
  if (inVariants) {
    entry.variants ??= {};
    entry.variants[key] = val;
    return;
  }
  if (key === "status" && (val === "draft" || val === "approved")) {
    entry.status = val;
  } else if (key === "template") {
    entry.template = val;
  }
}

/** Parse a `copy/catalog.toml` file without external runtime dependencies. */
export function parseCatalogToml(raw: string): CopyCatalog {
  const catalog: CopyCatalog = {};
  let currentId: string | null = null;
  let inVariants = false;

  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const section = matchSectionHeader(line);
    if (section) {
      currentId = section.id;
      inVariants = section.inVariants;
      catalog[currentId] ??= inVariants ? { status: "draft", variants: {} } : { status: "draft" };
      continue;
    }
    if (currentId) applySectionLine(catalog, currentId, inVariants, line);
  }
  return catalog;
}

/** Serialize a copy catalog deterministically back to TOML. */
export function serializeCatalogToml(catalog: CopyCatalog): string {
  const lines = [
    "# Canonical UI Copy Provenance Catalog",
    '# - status = "draft"    -> marked with a dotted amber underline in DM Sans (AI-authored, awaiting review)',
    '# - status = "approved" -> rendered in DM Sans (explicitly approved by the user)',
    "#",
    '# Guardrail: AI agents must never self-approve UI copy; only set status = "approved" when explicitly approved by the user (confirmed via scripts/guard-copy-catalog.sh).',
    "",
  ];

  for (const id of Object.keys(catalog).toSorted()) {
    const entry = catalog[id];
    if (!entry) continue;
    lines.push(`[entries.${JSON.stringify(id)}]`, `status = ${JSON.stringify(entry.status)}`);
    if (entry.template !== undefined) {
      lines.push(`template = ${JSON.stringify(entry.template)}`);
    }
    if (entry.variants && Object.keys(entry.variants).length > 0) {
      lines.push(`[entries.${JSON.stringify(id)}.variants]`);
      for (const variantKey of Object.keys(entry.variants).toSorted()) {
        const val = entry.variants[variantKey];
        if (val !== undefined) lines.push(`${variantKey} = ${JSON.stringify(val)}`);
      }
    }
    lines.push("");
  }
  return lines.join("\n");
}

/** Project a `CopyDecision` map into a plain `Record<copyId, CopyEntry>` for overlay hydration. */
export function copyDecisionsToCatalog(decisions: ReadonlyMap<string, CopyDecision>): CopyCatalog {
  const out: CopyCatalog = {};
  for (const d of decisions.values()) {
    out[d.copyId] = {
      status: d.status,
      ...(d.template !== undefined ? { template: d.template } : {}),
      ...(d.variants ? { variants: { ...d.variants } } : {}),
    };
  }
  return out;
}
