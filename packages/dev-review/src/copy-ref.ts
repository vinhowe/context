import type { CopyEntry } from "@context/issues/core";

interface RenderedSegment {
  text: string;
  isParam: boolean;
}

/** Split a template string into prose vs. interpolated value segments for visual provenance. */
function renderTemplateSegments(template: string, params: Record<string, string | number>): RenderedSegment[] {
  const segments: RenderedSegment[] = [];
  const regex = /\{([a-zA-Z0-9_]+)\}/g;
  let lastIndex = 0;

  for (const match of template.matchAll(regex)) {
    const start = match.index;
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

export type CopyParams = Readonly<Record<string, string | number>>;

export interface CopyRef {
  readonly copy: string;
  readonly params?: CopyParams;
  readonly variant?: string;
}

/** Text on screen: data as a plain string, or copy resolved from the catalog. */
export type CopyValue = string | CopyRef;

export interface CopyEntryLookup {
  entry(id: string): CopyEntry | undefined;
}

export interface CopyTextOptions {
  variant?: string | undefined;
  params?: CopyParams | undefined;
}

export interface CopyTextResult {
  draft: boolean;
  segments: RenderedSegment[];
  text: string;
}

/** Build a reference to a catalog entry with optional interpolation params and variant. */
export function copy(id: string, params?: CopyParams, variantName?: string): CopyRef {
  return {
    copy: id,
    ...(params ? { params } : {}),
    ...(variantName ? { variant: variantName } : {}),
  };
}

/** Build a reference to a specific named variant of a catalog entry. */
export function variant(id: string, name: string): CopyRef {
  return { copy: id, variant: name };
}

/** Whether a `CopyValue` is a reference to the given catalog entry id. */
export function isCopy(value: CopyValue | null | undefined, id: string): value is CopyRef {
  return typeof value === "object" && value?.copy === id;
}

function resolveTemplate(entry: CopyEntry | undefined, id: string, variantName?: string): string {
  if (!entry) return id;
  if (variantName && entry.variants?.[variantName] !== undefined) return entry.variants[variantName];
  return entry.template ?? id;
}

/** Resolve a catalog entry into draft status, styled segments, and plain string text. */
export function copyText(
  store: CopyEntryLookup | undefined,
  id: string,
  options: CopyTextOptions = {},
): CopyTextResult {
  const entry = store?.entry(id);
  const draft = (entry?.status ?? "draft") === "draft";
  const segments = renderTemplateSegments(
    resolveTemplate(entry, id, options.variant),
    options.params ? { ...options.params } : {},
  );
  return { draft, segments, text: segments.map((s) => s.text).join("") };
}

/** Resolve a `CopyRef` against a store into draft status, segments, and plain text. */
export function resolveCopyRef(store: CopyEntryLookup | undefined, ref: CopyRef): CopyTextResult {
  return copyText(store, ref.copy, { variant: ref.variant, params: ref.params });
}

/** Resolve a `CopyValue` to plain text (leaving data strings untouched). */
export function plain(store: CopyEntryLookup | undefined, value: CopyValue): string {
  return typeof value === "string" ? value : resolveCopyRef(store, value).text;
}

/** Per UTF-16 unit, whether it is draft copy (not data, not approved), for marking runs in a label. */
export function draftAt(store: CopyEntryLookup | undefined, value: CopyValue): boolean[] {
  if (typeof value === "string") return Array.from({ length: value.length }, () => false);
  const { draft, segments } = resolveCopyRef(store, value);
  return segments.flatMap((segment) => Array.from({ length: segment.text.length }, () => draft && !segment.isParam));
}
