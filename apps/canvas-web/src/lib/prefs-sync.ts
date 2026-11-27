import type { ToolPrefsSnapshot } from "#lib/wasm/bridge";

const OWNER_KEY = "canvas:user-prefs";
const GUEST_KEY = "canvas:guest-prefs";

/** Share-link visitors (`?share=...` or `?guest=1`) never inherit owner Vim/tool preferences. */
function isShareGuest(): boolean {
  const params = new URLSearchParams(window.location.search);
  return params.has("share") || params.has("guest");
}

function readLocalPrefs(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeLocalPrefs(key: string, rawJson: string): void {
  try {
    window.localStorage.setItem(key, rawJson);
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

/** Load per-user preferences: synced via `/api/prefs` for your devices, local-only for share-link guests. */
export async function loadUserPrefsJson(): Promise<string | null> {
  if (isShareGuest()) {
    return readLocalPrefs(GUEST_KEY);
  }
  try {
    const res = await fetch("/api/prefs", { headers: { Accept: "application/json" } });
    if (res.ok) {
      const text = await res.text();
      writeLocalPrefs(OWNER_KEY, text);
      return text;
    }
  } catch {
    // Offline fallback below.
  }
  return readLocalPrefs(OWNER_KEY);
}

/** Persist per-user preferences locally and, for non-guest sessions, sync across your devices. */
export function saveUserPrefs(prefs: ToolPrefsSnapshot): void {
  const raw = JSON.stringify(prefs);
  if (isShareGuest()) {
    writeLocalPrefs(GUEST_KEY, raw);
    return;
  }
  writeLocalPrefs(OWNER_KEY, raw);
  void fetch("/api/prefs", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: raw,
  }).catch(() => {
    // Offline save already recorded in localStorage.
  });
}
