// Watches the vault for note changes and reports them, debounced and content-checked —
// the missing half of the lens contract (liveness is subscription, not ticking). Hand
// edits, `ob` sync arrivals, and the server's own writes all surface here; consumers
// dedupe echoes by sha. `ob` rewrites files on sync without changing content, so events
// only fire when the sha actually moved.

import { watch, type FSWatcher } from "node:fs";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join, sep } from "node:path";
import { asError, errorCode } from "./narrow.js";

const DEBOUNCE_MS = 300;

export interface VaultWatcher {
  close(): void;
}

/** Paths we never report: hidden files/dirs (.obsidian, .trash, .git) and sync-conflict
 *  copies. `rel` is vault-relative. */
function ignored(rel: string): boolean {
  if (!rel.endsWith(".md")) return true;
  if (rel.split(sep).some((part) => part.startsWith("."))) return true;
  if (/conflict/i.test(rel)) return true;
  return false;
}

export function watchVault(
  vaultDir: string,
  onChange: (relPath: string, sha: string) => void,
  onError: (err: Error) => void,
): VaultWatcher {
  const shas = new Map<string, string>();
  const timers = new Map<string, NodeJS.Timeout>();

  async function settle(rel: string): Promise<void> {
    timers.delete(rel);
    let content: string;
    try {
      content = await readFile(join(vaultDir, rel), "utf8");
    } catch (err) {
      if (errorCode(err) !== "ENOENT") {
        onError(asError(err));
        return;
      }
      shas.delete(rel); // deleted/renamed away — subscribers must invalidate cached state
      onChange(rel, "");
      return;
    }
    const sha = createHash("sha256").update(content, "utf8").digest("hex");
    if (shas.get(rel) === sha) return; // sync rewrite / touch — content didn't move
    shas.set(rel, sha);
    onChange(rel, sha);
  }

  let watcher: FSWatcher;
  try {
    watcher = watch(vaultDir, { recursive: true }, (_event, filename) => {
      if (!filename) return;
      const rel = filename;
      if (ignored(rel)) return;
      // Debounce per path: editors and sync write in bursts; report once, settled.
      const t = timers.get(rel);
      if (t) clearTimeout(t);
      timers.set(
        rel,
        setTimeout(() => void settle(rel), DEBOUNCE_MS),
      );
    });
  } catch (err) {
    onError(asError(err));
    return { close: () => undefined };
  }
  // A watcher that dies silently is a scheduler-flag-to-a-log-file all over again.
  watcher.on("error", (err) => onError(err));

  return {
    close: () => {
      watcher.close();
      for (const t of timers.values()) clearTimeout(t);
    },
  };
}
