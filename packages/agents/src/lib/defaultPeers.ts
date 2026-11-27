/**
 * Seeds default SSH peer machines (e.g. `neutron`) once in desktop mode so they connect and save
 * automatically into the connection catalog without re-adding them if the user removes them later.
 */
import { desktopBridge } from "./desktop";
import { connectSsh, type Machine } from "./machines";

const STORAGE_KEY = "context.agents.seededSshPeers";
const inflight = new Set<string>();

function readSeeded(): Set<string> {
  if (typeof localStorage === "undefined") return new Set();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

function writeSeeded(set: ReadonlySet<string>): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...set]));
  } catch {
    // Ignore storage failures.
  }
}

function alreadyKnown(alias: string, known: readonly Machine[]): boolean {
  const lower = alias.toLowerCase();
  return known.some(
    (m) => m.kind === "ssh" && (m.label.toLowerCase() === lower || (m.address?.toLowerCase().includes(lower) ?? false)),
  );
}

/** Connect each default SSH peer once when running under `desktopBridge`. */
export function seedDefaultSshPeers(aliases: readonly string[], known: readonly Machine[]): void {
  const bridge = desktopBridge;
  if (!bridge || aliases.length === 0) return;
  const seeded = readSeeded();
  for (const raw of aliases) {
    const alias = raw.trim();
    if (!alias || seeded.has(alias) || inflight.has(alias) || alreadyKnown(alias, known)) continue;
    inflight.add(alias);
    void bridge
      .resolveSshHost(alias)
      .then((target) => connectSsh(target))
      .then(
        () => {
          seeded.add(alias);
          writeSeeded(seeded);
        },
        () => {
          // Leave unseeded on transient startup failure so next launch can retry.
        },
      )
      .finally(() => {
        inflight.delete(alias);
      });
  }
}
