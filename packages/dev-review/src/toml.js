export { parseCatalogToml, serializeCatalogToml } from "@context/issues/core";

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
