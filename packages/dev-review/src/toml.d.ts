export type CopyStatus = "draft" | "approved";

export interface CopyEntry {
  status: CopyStatus;
  template?: string;
  variants?: Record<string, string>;
}

export type CopyCatalog = Record<string, CopyEntry>;

export interface RenderedSegment {
  text: string;
  isParam: boolean;
}

export function parseCatalogToml(raw: string): CopyCatalog;
export function serializeCatalogToml(catalog: CopyCatalog): string;
export function renderTemplateSegments(template: string, params: Record<string, string | number>): RenderedSegment[];
