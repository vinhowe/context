// Optional host-provided link metadata (page titles & site favicons), wired by AgentsView when
// embedded in the Electron desktop app where window.sidebar IPC is available.
import { createLinkIconApplicator, type FetchLinkIcon, type FetchLinkTitle } from "@context/editor";

export interface LinkMetaProvider {
  readonly fetchLinkTitle?: FetchLinkTitle | undefined;
  readonly fetchLinkIcon?: FetchLinkIcon | undefined;
}

let active: LinkMetaProvider = {};
const applicators = new WeakMap<FetchLinkIcon, (el: HTMLElement) => void>();

export function setLinkMeta(provider: LinkMetaProvider): void {
  active = provider;
}

export function getLinkMeta(): LinkMetaProvider {
  return active;
}

/** Prepend cached per-host favicons to web links under `el` when a favicon provider is active. */
export function applyLinkIcons(el: HTMLElement): void {
  const fetchIcon = active.fetchLinkIcon;
  if (!fetchIcon) return;
  let apply = applicators.get(fetchIcon);
  if (!apply) {
    apply = createLinkIconApplicator(fetchIcon);
    applicators.set(fetchIcon, apply);
  }
  apply(el);
}
