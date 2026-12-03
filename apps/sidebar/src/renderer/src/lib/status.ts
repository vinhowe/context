import type { SyncStatus } from "$shared/ipc";
import { copyPlain } from "./copy";
import { outline } from "./selection.svelte";
import { ago } from "./time";
import { ui } from "./ui.svelte";

export type ModeVariant =
  "command" | "filter" | "switcher" | "cycle" | "help" | "names" | "insert" | "edit" | "write" | "visual" | "normal";

export function modeOf(): ModeVariant {
  if (ui.overlay) return ui.overlay.kind;
  if (ui.editing) return ui.vimMode === "insert" ? "insert" : "edit";
  if (ui.composerFocused) return ui.vimMode === "insert" ? "insert" : "write";
  return outline.range.size ? "visual" : "normal";
}

/** Sync, in a word: quiet when all is well, amber when this device is cut off. */
export function syncTitle(s: SyncStatus, now: number): string {
  const waiting = s.pending
    ? copyPlain("sidebar.sync.waiting", { count: s.pending }, "count")
    : copyPlain("sidebar.sync.waiting", undefined, "none");
  const hub = "neutron";
  if (s.state === "online") {
    return s.pending
      ? copyPlain("sidebar.sync.online", { count: s.pending, hub }, "sending")
      : copyPlain("sidebar.sync.online", { hub }, "synced");
  }
  if (s.state === "connecting") return copyPlain("sidebar.sync.connecting", { hub, waiting });
  const heard = s.lastSync ? ago(s.lastSync, now) : null;
  if (!heard) return copyPlain("sidebar.sync.offline", { waiting }, "never");
  return heard === "now"
    ? copyPlain("sidebar.sync.offline", { waiting }, "now")
    : copyPlain("sidebar.sync.offline", { waiting, ago: heard }, "ago");
}
