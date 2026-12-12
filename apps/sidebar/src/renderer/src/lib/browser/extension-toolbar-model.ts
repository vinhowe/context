// Pure pinning, ordering, and icon URL helpers for Context's browser extension toolbar.
import type { BrowserExtensionInfo } from "$shared/browser-ipc";
import type { ElectronBrowserActionEntry } from "../global";

const DEFAULT_INITIAL_PIN_COUNT = 4;

export interface ExtensionToolbarPrefs {
  readonly initialized: boolean;
  readonly pinnedIds: readonly string[];
}

export interface ResolvedExtensionAction {
  readonly id: string;
  readonly name: string;
  readonly title: string;
  readonly badgeText: string;
  readonly badgeColor: string;
  readonly iconUrl: string;
  readonly pinned: boolean;
  readonly hasAction: boolean;
}

function dedupeIds(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    const trimmed = id.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export function parseExtensionToolbarPrefs(raw: unknown): ExtensionToolbarPrefs {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { initialized: false, pinnedIds: [] };
  }
  const rec = raw as Record<string, unknown>;
  const initialized = rec.initialized === true;
  const pinnedRaw = Array.isArray(rec.pinnedIds) ? rec.pinnedIds.filter((x): x is string => typeof x === "string") : [];
  return { initialized, pinnedIds: dedupeIds(pinnedRaw) };
}

/** Resolve ordered pinned + unpinned extension IDs against currently available IDs. */
export function partitionExtensionIds(
  prefs: ExtensionToolbarPrefs,
  availableIds: readonly string[],
): { readonly pinned: readonly string[]; readonly unpinned: readonly string[] } {
  const availableSet = new Set(availableIds);
  if (!prefs.initialized) {
    const pinned = availableIds.slice(0, DEFAULT_INITIAL_PIN_COUNT);
    const pinnedSet = new Set(pinned);
    return { pinned, unpinned: availableIds.filter((id) => !pinnedSet.has(id)) };
  }
  const pinned = prefs.pinnedIds.filter((id) => availableSet.has(id));
  const pinnedSet = new Set(pinned);
  const unpinned = availableIds.filter((id) => !pinnedSet.has(id));
  return { pinned, unpinned };
}

/** Pin or unpin an extension ID; pins append to the end of the pinned toolbar strip. */
export function togglePinnedExtension(
  prefs: ExtensionToolbarPrefs,
  id: string,
  availableIds: readonly string[],
): ExtensionToolbarPrefs {
  const current = partitionExtensionIds(prefs, availableIds).pinned;
  const exists = current.includes(id);
  const next = exists ? current.filter((x) => x !== id) : [...current, id];
  return { initialized: true, pinnedIds: dedupeIds(next) };
}

/** Move a pinned extension one slot earlier (`-1`) or later (`+1`). */
export function stepPinnedExtension(
  prefs: ExtensionToolbarPrefs,
  id: string,
  delta: -1 | 1,
  availableIds: readonly string[],
): ExtensionToolbarPrefs {
  const current = [...partitionExtensionIds(prefs, availableIds).pinned];
  const idx = current.indexOf(id);
  const target = idx + delta;
  if (idx < 0 || target < 0 || target >= current.length) return prefs;
  const swap = current[target];
  if (!swap) return prefs;
  current[target] = id;
  current[idx] = swap;
  return { initialized: true, pinnedIds: current };
}

/** Reorder a pinned extension before or after another pinned extension (drag-and-drop). */
export function reorderPinnedExtension(
  prefs: ExtensionToolbarPrefs,
  dragId: string,
  targetId: string,
  position: "before" | "after",
  availableIds: readonly string[],
): ExtensionToolbarPrefs {
  if (dragId === targetId) return prefs;
  const current = [...partitionExtensionIds(prefs, availableIds).pinned];
  if (!current.includes(dragId) || !current.includes(targetId)) return prefs;
  const without = current.filter((x) => x !== dragId);
  const targetIdx = without.indexOf(targetId);
  if (targetIdx < 0) return prefs;
  const insertAt = position === "before" ? targetIdx : targetIdx + 1;
  without.splice(insertAt, 0, dragId);
  return { initialized: true, pinnedIds: without };
}

export function extensionActionIconUrl(
  extensionId: string,
  tabId: number,
  partition: string,
  iconModified?: string | number,
): string {
  const params = new URLSearchParams({ tabId: String(tabId), partition });
  if (iconModified !== undefined && String(iconModified).length > 0) {
    params.set("t", String(iconModified));
  }
  return `crx://extension-icon/${extensionId}/32/2?${params.toString()}`;
}

export function resolveExtensionToolbarItems(opts: {
  readonly prefs: ExtensionToolbarPrefs;
  readonly actions: readonly ElectronBrowserActionEntry[];
  readonly extensions: readonly BrowserExtensionInfo[];
  readonly tabId: number;
  readonly partition: string;
}): {
  readonly pinned: readonly ResolvedExtensionAction[];
  readonly unpinned: readonly ResolvedExtensionAction[];
  readonly allIds: readonly string[];
} {
  const actionById = new Map(opts.actions.map((a) => [a.id, a]));
  const extById = new Map(opts.extensions.map((e) => [e.id, e]));

  const availableIds: string[] = [];
  const seen = new Set<string>();
  for (const action of opts.actions) {
    if (!seen.has(action.id)) {
      seen.add(action.id);
      availableIds.push(action.id);
    }
  }
  for (const ext of opts.extensions) {
    if (ext.enabled && !seen.has(ext.id)) {
      seen.add(ext.id);
      availableIds.push(ext.id);
    }
  }

  const { pinned: pinnedIds, unpinned: unpinnedIds } = partitionExtensionIds(opts.prefs, availableIds);

  const buildItem = (id: string, pinned: boolean): ResolvedExtensionAction => {
    const action = actionById.get(id);
    const ext = extById.get(id);
    const tabInfo = action && opts.tabId > -1 ? action.tabs?.[opts.tabId] : undefined;
    const mergedTitle = tabInfo?.title ?? action?.title ?? ext?.name ?? id;
    const badgeText = tabInfo?.text ?? action?.text ?? "";
    const badgeColor = tabInfo?.color ?? action?.color ?? "#52525b";
    const iconModified = tabInfo?.iconModified ?? action?.iconModified;
    return {
      id,
      name: ext?.name ?? mergedTitle,
      title: mergedTitle,
      badgeText,
      badgeColor,
      iconUrl: extensionActionIconUrl(id, opts.tabId, opts.partition, iconModified),
      pinned,
      hasAction: action !== undefined,
    };
  };

  return {
    pinned: pinnedIds.map((id) => buildItem(id, true)),
    unpinned: unpinnedIds.map((id) => buildItem(id, false)),
    allIds: availableIds,
  };
}
