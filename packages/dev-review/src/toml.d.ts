import type { CopyCatalog, CopyEntry, CopyStatus } from "@context/issues/core";

export type { CopyCatalog, CopyEntry, CopyStatus };

export interface RenderedSegment {
  text: string;
  isParam: boolean;
}

export function parseCatalogToml(raw: string): CopyCatalog;
export function serializeCatalogToml(catalog: CopyCatalog): string;
export function renderTemplateSegments(template: string, params: Record<string, string | number>): RenderedSegment[];
