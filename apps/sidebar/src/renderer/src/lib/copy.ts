// UI copy from the repo's catalog (`copy/catalog.toml`, ids under `sidebar.`).
// Data (thread titles, entry prose, dates, counts) is plain text; interface copy resolves here so
// draft entries carry a dotted amber underline (`--color-draft`) and approved entries render plain in DM Sans.
import { copy, copyText, createCopyStore, plain, type CopyParams, type CopyRef } from "@context/dev-review";
import { initialCatalog } from "virtual:copy-catalog";

export const copyStore = createCopyStore(initialCatalog);

export type { CopyParams, CopyRef };
export { copy as copyRef };

/** Resolve a catalog entry to plain text (for tooltips, aria-labels, editor placeholders, titles). */
export function copyPlain(id: string, params?: CopyParams, variant?: string): string {
  return copyText(copyStore, id, { variant, params }).text;
}

/** Resolve a CopyRef to plain text. */
export function copyPlainRef(ref: CopyRef): string {
  return plain(copyStore, ref);
}

/** Whether a catalog entry is still in draft status (for styling non-DOM surfaces like placeholders). */
function isDraftCopy(id: string): boolean {
  return copyText(copyStore, id).draft;
}

/** Placeholder CSS class when a catalog entry is still in draft status. */
export function draftPlaceholder(id: string | undefined): string {
  return id && isDraftCopy(id) ? "placeholder-draft" : "";
}
