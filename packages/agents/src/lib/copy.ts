/**
 * UI copy, from the repo's catalog (`copy/catalog.toml`, ids under `agents.`). A plain string on
 * screen is data (a title, a path, a model name); anything Agents says itself is a `CopyRef`, so
 * the catalog decides its words and whether they read as draft or approved.
 *
 *   nav.message = copy("agents.sidebar.archived", { title: thread.title });
 */
import { copyText, createCopyStore } from "@context/dev-review";
import { initialCatalog } from "virtual:copy-catalog";

export type CopyStore = ReturnType<typeof createCopyStore>;

export const copyStore: CopyStore = createCopyStore(initialCatalog);

let activeStore: CopyStore = copyStore;

/** Swap the active copy store (for example, when embedded inside another app's DevOverlay). */
export function useCopyStore(external?: CopyStore): CopyStore {
  activeStore = external ?? copyStore;
  return activeStore;
}

type Params = Readonly<Record<string, string | number>>;

export interface CopyRef {
  readonly copy: string;
  readonly params?: Params;
  readonly variant?: string;
}

/** Text on screen: data as a string, or copy from the catalog. */
export type Text = string | CopyRef;

export const copy = (id: string, params?: Params): CopyRef => (params ? { copy: id, params } : { copy: id });

export const variant = (id: string, name: string): CopyRef => ({ copy: id, variant: name });

/** Whether the text is that catalog entry, as when a message is replaced only while it still shows. */
export const isCopy = (text: Text | null, id: string): boolean => typeof text === "object" && text?.copy === id;

const resolve = (text: CopyRef) =>
  copyText(activeStore, text.copy, { variant: text.variant, params: text.params ? { ...text.params } : undefined });

export const plain = (text: Text): string => (typeof text === "string" ? text : resolve(text).text);

/** Per UTF-16 unit, whether it's draft copy (not data, not approved), for marking runs in a label. */
export function draftAt(text: Text): boolean[] {
  if (typeof text === "string") return Array.from({ length: text.length }, () => false);
  const { draft, segments } = resolve(text);
  return segments.flatMap((segment) => Array.from({ length: segment.text.length }, () => draft && !segment.isParam));
}
