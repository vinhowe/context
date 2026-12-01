function unescapeTomlString(raw) {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return JSON.parse(trimmed);
  }
  return trimmed;
}

function applySectionLine(catalog, currentId, inVariants, line) {
  const eq = line.indexOf("=");
  if (eq === -1) return;
  const key = line.slice(0, eq).trim();
  const val = unescapeTomlString(line.slice(eq + 1));
  const entry = catalog[currentId];
  if (!entry) return;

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

function matchSectionHeader(line) {
  const variantMatch = line.match(/^\[entries\."([^"]+)"\.variants\]$/);
  if (variantMatch?.[1]) return { id: variantMatch[1], inVariants: true };
  const entryMatch = line.match(/^\[entries\."([^"]+)"\]$/);
  if (entryMatch?.[1]) return { id: entryMatch[1], inVariants: false };
  return null;
}

/** Parse a `copy/catalog.toml` file without external runtime dependencies. */
export function parseCatalogToml(raw) {
  const catalog = {};
  let currentId = null;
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
export function serializeCatalogToml(catalog) {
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
    lines.push(`[entries.${JSON.stringify(id)}]`);
    lines.push(`status = ${JSON.stringify(entry.status)}`);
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

/** Split a template string into prose vs. interpolated value segments for visual provenance. */
export function renderTemplateSegments(template, params) {
  const segments = [];
  const regex = /\{([a-zA-Z0-9_]+)\}/g;
  let lastIndex = 0;

  for (const match of template.matchAll(regex)) {
    const start = match.index ?? 0;
    if (start > lastIndex) {
      segments.push({ text: template.slice(lastIndex, start), isParam: false });
    }
    const key = match[1] ?? "";
    const value = params[key];
    segments.push({ text: value !== undefined ? String(value) : match[0], isParam: true });
    lastIndex = start + match[0].length;
  }

  if (lastIndex < template.length) {
    segments.push({ text: template.slice(lastIndex), isParam: false });
  }
  return segments;
}
