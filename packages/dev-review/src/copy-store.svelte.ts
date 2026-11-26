import type { CopyCatalog, CopyEntry, CopyStatus } from "./toml.js";

export interface CopyReviewAdapter {
  reviewMode: boolean;
  readonly draftCount: number;
  entry(id: string): CopyEntry | undefined;
  saveEntry(
    id: string,
    update: { status: CopyStatus; template?: string; variants?: Record<string, string> },
  ): Promise<boolean>;
}

class ReactiveCopyStore implements CopyReviewAdapter {
  catalog: CopyCatalog;
  reviewMode = $state(false);

  constructor(
    initial: CopyCatalog,
    private endpoint: string,
  ) {
    this.catalog = $state(structuredClone(initial));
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

    if (import.meta.env.DEV) {
      const res = await fetch(this.endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, ...update }),
      });
      return res.ok;
    }
    return true;
  }
}

/** Create a reactive Copy Provenance store backed by the dev-review Vite middleware. */
export function createCopyStore(initial: CopyCatalog, endpoint = "/__copy/review"): CopyReviewAdapter {
  return new ReactiveCopyStore(initial, endpoint);
}
