import { describe, expect, it } from "vitest";
import {
  extensionActionIconUrl,
  parseExtensionToolbarPrefs,
  partitionExtensionIds,
  reorderPinnedExtension,
  stepPinnedExtension,
  togglePinnedExtension,
  type ExtensionToolbarPrefs,
} from "./extension-toolbar-model";

describe("extension toolbar pinning & ordering", () => {
  const all = ["ext-a", "ext-b", "ext-c", "ext-d", "ext-e", "bitwarden"];

  it("defaults to pinning the first 4 extensions before user customization and overflows the rest", () => {
    const uninit: ExtensionToolbarPrefs = { initialized: false, pinnedIds: [] };
    const { pinned, unpinned } = partitionExtensionIds(uninit, all);
    expect(pinned).toEqual(["ext-a", "ext-b", "ext-c", "ext-d"]);
    expect(unpinned).toEqual(["ext-e", "bitwarden"]);
  });

  it("pins, unpins, steps, and drag-reorders extensions cleanly while pruning uninstalled ones", () => {
    let prefs: ExtensionToolbarPrefs = { initialized: false, pinnedIds: [] };

    // Pin bitwarden -> materializes defaults + appends bitwarden.
    prefs = togglePinnedExtension(prefs, "bitwarden", all);
    expect(prefs.initialized).toBe(true);
    expect(prefs.pinnedIds).toEqual(["ext-a", "ext-b", "ext-c", "ext-d", "bitwarden"]);

    // Unpin ext-b.
    prefs = togglePinnedExtension(prefs, "ext-b", all);
    expect(prefs.pinnedIds).toEqual(["ext-a", "ext-c", "ext-d", "bitwarden"]);

    // Drag bitwarden before ext-a so it sits first in the toolbar.
    prefs = reorderPinnedExtension(prefs, "bitwarden", "ext-a", "before", all);
    expect(prefs.pinnedIds).toEqual(["bitwarden", "ext-a", "ext-c", "ext-d"]);

    // Step ext-c earlier by 1.
    prefs = stepPinnedExtension(prefs, "ext-c", -1, all);
    expect(prefs.pinnedIds).toEqual(["bitwarden", "ext-c", "ext-a", "ext-d"]);

    // Prunes uninstalled extensions without losing surviving order.
    const { pinned, unpinned } = partitionExtensionIds(prefs, ["ext-a", "bitwarden", "ext-e"]);
    expect(pinned).toEqual(["bitwarden", "ext-a"]);
    expect(unpinned).toEqual(["ext-e"]);

    // Round-trips cleanly through defensive JSON parser.
    const parsed = parseExtensionToolbarPrefs(JSON.parse(JSON.stringify(prefs)) as unknown);
    expect(parsed).toEqual(prefs);
  });

  it("builds crx:// extension icon URLs with tabId, partition, and cache-busting revision", () => {
    expect(extensionActionIconUrl("bitwarden", 42, "persist:browser", 7)).toBe(
      "crx://extension-icon/bitwarden/32/2?tabId=42&partition=persist%3Abrowser&t=7",
    );
  });
});
