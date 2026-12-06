// Apply human copy review decisions from ops.jsonl into a `copy/catalog.toml` file.
import { readFileSync, writeFileSync } from "node:fs";
import { parseCatalogToml, serializeCatalogToml, type CopyEntry } from "./copy-catalog.ts";
import type { CopyDecision } from "./types.ts";

function entryDiffers(entry: CopyEntry, decision: CopyDecision): boolean {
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
  const catalog = parseCatalogToml(readFileSync(catalogPath, "utf8"));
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

  if (updated.length > 0) writeFileSync(catalogPath, serializeCatalogToml(catalog), "utf8");
  return { updated: updated.sort(), skipped: skipped.sort() };
}
