// Apply human copy review decisions from ops.jsonl into a `copy/catalog.toml` file.
import { readFileSync, writeFileSync } from "node:fs";
import type { CopyDecision, CopyStatus } from "./types.ts";

interface CatalogEntry {
  status: CopyStatus;
  template?: string;
  variants?: Record<string, string>;
}

type Catalog = Record<string, CatalogEntry>;

const unquote = (raw: string): string => {
  const t = raw.trim();
  return t.startsWith('"') && t.endsWith('"') && t.length >= 2 ? (JSON.parse(t) as string) : t;
};

function parseHeader(line: string): { id: string; inVariants: boolean } | null {
  const v = /^\[entries\."([^"]+)"\.variants\]$/.exec(line);
  if (v?.[1]) return { id: v[1], inVariants: true };
  const e = /^\[entries\."([^"]+)"\]$/.exec(line);
  return e?.[1] ? { id: e[1], inVariants: false } : null;
}

function applyTomlLine(catalog: Catalog, id: string, inVariants: boolean, line: string): void {
  const eq = line.indexOf("=");
  const entry = catalog[id];
  if (eq === -1 || !entry) return;
  const key = line.slice(0, eq).trim();
  const val = unquote(line.slice(eq + 1));
  if (inVariants) {
    entry.variants ??= {};
    entry.variants[key] = val;
  } else if (key === "status" && (val === "draft" || val === "approved")) {
    entry.status = val;
  } else if (key === "template") {
    entry.template = val;
  }
}

function parseCatalog(raw: string): Catalog {
  const catalog: Catalog = {};
  let currentId: string | null = null;
  let inVariants = false;
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const header = parseHeader(line);
    if (header) {
      currentId = header.id;
      inVariants = header.inVariants;
      catalog[currentId] ??= inVariants ? { status: "draft", variants: {} } : { status: "draft" };
      continue;
    }
    if (currentId) applyTomlLine(catalog, currentId, inVariants, line);
  }
  return catalog;
}

function serializeCatalog(catalog: Catalog): string {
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
    if (entry.template !== undefined) lines.push(`template = ${JSON.stringify(entry.template)}`);
    if (entry.variants && Object.keys(entry.variants).length > 0) {
      lines.push(`[entries.${JSON.stringify(id)}.variants]`);
      for (const k of Object.keys(entry.variants).toSorted()) {
        const val = entry.variants[k];
        if (val !== undefined) lines.push(`${k} = ${JSON.stringify(val)}`);
      }
    }
    lines.push("");
  }
  return lines.join("\n");
}

function entryDiffers(entry: CatalogEntry, decision: CopyDecision): boolean {
  if (entry.status !== decision.status) return true;
  if (decision.template !== undefined && entry.template !== decision.template) return true;
  if (decision.variants) {
    for (const [k, v] of Object.entries(decision.variants)) {
      if (entry.variants?.[k] !== v) return true;
    }
  }
  return false;
}

export interface ApplyCopyResult {
  updated: string[];
  skipped: string[];
}

/** Apply projected human copy decisions onto `catalogPath`. Only updates existing entries that differ. */
export function applyCopyDecisionsToCatalog(
  catalogPath: string,
  decisions: ReadonlyMap<string, CopyDecision>,
): ApplyCopyResult {
  const catalog = parseCatalog(readFileSync(catalogPath, "utf8"));
  const updated: string[] = [];
  const skipped: string[] = [];

  for (const decision of decisions.values()) {
    const entry = catalog[decision.copyId];
    if (!entry) {
      skipped.push(decision.copyId);
      continue;
    }
    if (!entryDiffers(entry, decision)) continue;
    entry.status = decision.status;
    if (decision.template !== undefined) entry.template = decision.template;
    if (decision.variants) entry.variants = { ...entry.variants, ...decision.variants };
    updated.push(decision.copyId);
  }

  if (updated.length > 0) writeFileSync(catalogPath, serializeCatalog(catalog), "utf8");
  return { updated: updated.sort(), skipped: skipped.sort() };
}
