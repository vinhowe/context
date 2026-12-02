/**
 * UI copy, from the repo's catalog (`copy/catalog.toml`, ids under `agents.`). A plain string on
 * screen is data (a title, a path, a model name); anything Agents says itself is a `CopyRef`, so
 * the catalog decides its words and whether they read as draft or approved.
 *
 *   nav.message = copy("agents.sidebar.archived", { title: thread.title });
 */
import {
  copy,
  createCopyStore,
  draftAt as draftAtFromStore,
  isCopy,
  plain as plainFromStore,
  variant,
  type CopyRef,
  type CopyValue,
} from "@context/dev-review";
import { initialCatalog } from "virtual:copy-catalog";

export type CopyStore = ReturnType<typeof createCopyStore>;

export const copyStore: CopyStore = createCopyStore(initialCatalog);

let activeStore: CopyStore = copyStore;

/** Swap the active copy store (for example, when embedded inside another app's DevOverlay). */
export function useCopyStore(external?: CopyStore): CopyStore {
  activeStore = external ?? copyStore;
  return activeStore;
}

/** Text on screen: data as a string, or copy from the catalog. */
export type Text = CopyValue;

export { copy, isCopy, variant, type CopyRef };

export const plain = (text: Text): string => plainFromStore(activeStore, text);

/** Per UTF-16 unit, whether it's draft copy (not data, not approved), for marking runs in a label. */
export const draftAt = (text: Text): boolean[] => draftAtFromStore(activeStore, text);
