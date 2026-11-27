import { getContext, setContext } from "svelte";
import {
  type CopyCatalog,
  type CopyEntry,
  type CopyStatus,
  type RenderedSegment,
  renderTemplateSegments,
} from "./toml.js";

const COPY_STORE_KEY = Symbol("context-copy-store");

export interface CopyReviewAdapter {
  reviewMode: boolean;
  readonly draftCount: number;
  entry(id: string): CopyEntry | undefined;
  saveEntry(
    id: string,
    update: { status: CopyStatus; template?: string; variants?: Record<string, string> },
  ): Promise<boolean>;
}

interface CopyTextOptions {
  variant?: string | undefined;
  params?: Record<string, string | number> | undefined;
}

interface CopyTextResult {
  draft: boolean;
  segments: RenderedSegment[];
  text: string;
}

class ReactiveCopyStore implements CopyReviewAdapter {
  catalog: CopyCatalog;
  reviewMode = $state(false);
  private endpoint: string;

  constructor(initial: CopyCatalog, endpoint: string) {
    this.catalog = $state(structuredClone(initial));
    this.endpoint = endpoint;
  }

  get draftCount(): number {
    return Object.values(this.catalog).filter((entry) => entry.status === "draft").length;
  }

  entry(id: string): CopyEntry | undefined {
    return this.catalog[id];
  }

  async saveEntry(
    id: string,
    update: { status: CopyStatus; template?: string; variants?: Record<string, string> },
  ): Promise<boolean> {
    const existing = this.catalog[id];
    if (!existing) return false;
    const next: CopyEntry = {
      status: update.status,
      ...(update.template !== undefined ? { template: update.template } : {}),
      ...(update.variants !== undefined ? { variants: update.variants } : {}),
    };
    this.catalog[id] = next;

    if (!this.endpoint) return true;
    try {
      const res = await fetch(this.endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, ...update }),
      });
      return res.ok;
    } catch {
      return false;
    }
  }
}

/** Create a reactive Copy Provenance store backed by the dev-review Vite middleware. */
export function createCopyStore(initial: CopyCatalog, endpoint = "/__copy/review"): CopyReviewAdapter {
  return new ReactiveCopyStore(initial, endpoint);
}

/** Provide a Copy Provenance store to descendant `<Copy>` and `<DevOverlay>` components via Svelte context. */
export function setCopyStore(store: CopyReviewAdapter): CopyReviewAdapter {
  setContext(COPY_STORE_KEY, store);
  return store;
}

/** Read the nearest ancestor Copy Provenance store from Svelte context, if any. */
export function getCopyStore(): CopyReviewAdapter | undefined {
  return getContext<CopyReviewAdapter | undefined>(COPY_STORE_KEY);
}

function resolveTemplate(entry: CopyEntry | undefined, id: string, variant?: string): string {
  if (!entry) return id;
  if (variant && entry.variants?.[variant] !== undefined) return entry.variants[variant];
  return entry.template ?? id;
}

/** Resolve a catalog entry into draft status, styled segments, and plain string text. */
export function copyText(
  store: CopyReviewAdapter | undefined,
  id: string,
  options: CopyTextOptions = {},
): CopyTextResult {
  const entry = store?.entry(id);
  const draft = (entry?.status ?? "draft") === "draft";
  const segments = renderTemplateSegments(resolveTemplate(entry, id, options.variant), options.params ?? {});
  return { draft, segments, text: segments.map((s) => s.text).join("") };
}
