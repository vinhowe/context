// The threads HUD's persisted placement and enabled state (userData/hud.json).
import { app } from "electron";
import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";

/** hud.json, as writeHudPrefs writes it. */
export interface HudPrefs {
  x?: number;
  y?: number;
  enabled?: boolean;
}

const hudPrefsPath = () => join(app.getPath("userData"), "hud.json");

function isHudPrefs(p: unknown): p is HudPrefs {
  if (typeof p !== "object" || p === null) return false;
  const { x, y, enabled } = p as Record<string, unknown>;
  return (
    [x, y].every((n) => n === undefined || typeof n === "number") &&
    (enabled === undefined || typeof enabled === "boolean")
  );
}

export function loadHudPrefs(): HudPrefs {
  try {
    const prefs: unknown = JSON.parse(readFileSync(hudPrefsPath(), "utf8"));
    return isHudPrefs(prefs) ? prefs : {};
  } catch {
    return {};
  }
}

export function writeHudPrefs(prefs: HudPrefs): void {
  try {
    writeFileSync(hudPrefsPath(), JSON.stringify(prefs), "utf8");
  } catch {
    /* best effort */
  }
}
