/**
 * Ensures default SSH peer machines (e.g. `neutron`) are connected in desktop mode whenever they
 * are missing from the connection catalog (first launch, or after an unreadable catalog reset),
 * unless explicitly dismissed by the user.
 */
import { desktopBridge } from "./desktop";
import { connectSsh, type Machine } from "./machines";

const DISMISSED_KEY = "context.agents.dismissedSshPeers";
const LEGACY_SEEDED_KEY = "context.agents.seededSshPeers";
const attempted = new Set<string>();

function readDismissed(): Set<string> {
  if (typeof localStorage === "undefined") return new Set();
  try {
    // Drop legacy "seeded once" key that permanently blocked re-seeding after catalog loss.
    localStorage.removeItem(LEGACY_SEEDED_KEY);
    const raw = localStorage.getItem(DISMISSED_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

function alreadyKnown(alias: string, known: readonly Machine[]): boolean {
  const lower = alias.toLowerCase();
  return known.some(
    (m) => m.kind === "ssh" && (m.label.toLowerCase() === lower || (m.address?.toLowerCase().includes(lower) ?? false)),
  );
}

/** Connect each missing default SSH peer once per session when running under `desktopBridge`. */
export function seedDefaultSshPeers(aliases: readonly string[], known: readonly Machine[]): void {
  const bridge = desktopBridge;
  if (!bridge || aliases.length === 0) return;
  const dismissed = readDismissed();
  for (const raw of aliases) {
    const alias = raw.trim();
    if (!alias || dismissed.has(alias) || attempted.has(alias) || alreadyKnown(alias, known)) continue;
    attempted.add(alias);
    void bridge
      .resolveSshHost(alias)
      .then((target) => connectSsh(target))
      .catch(() => {
        // Leave in `attempted` for this session so reactive updates do not hammer an offline host;
        // next launch will retry automatically.
      });
  }
}
