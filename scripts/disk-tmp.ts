// Disk-backed temp directory helper: on Linux (`neutron`), `/tmp` is a memory+swap-backed tmpfs,
// so large or leaked Chrome profiles, SQLite scratch dirs, and Cargo temp files must live under
// `~/.cache/tmp` on disk and clean up automatically on process exit/signals.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const registeredDirs = new Set<string>();
let hooksInstalled = false;

function cleanupRegisteredDirs(): void {
  for (const dir of [...registeredDirs]) {
    registeredDirs.delete(dir);
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup during exit/signal handling.
    }
  }
}

function installCleanupHooks(): void {
  if (hooksInstalled) return;
  hooksInstalled = true;
  process.once("exit", cleanupRegisteredDirs);
  for (const sig of ["SIGINT", "SIGTERM"] as const) {
    process.once(sig, () => {
      cleanupRegisteredDirs();
      process.exit(sig === "SIGINT" ? 130 : 143);
    });
  }
}

/** Return a disk-backed temp root (`~/.cache/tmp` on Linux unless `TMPDIR` points off `/tmp`). */
export function diskTmpDir(): string {
  const envTmp = process.env.TMPDIR?.trim();
  const root =
    envTmp && envTmp !== "/tmp" && !envTmp.startsWith("/tmp/")
      ? envTmp
      : process.platform === "linux"
        ? join(homedir(), ".cache", "tmp")
        : tmpdir();
  mkdirSync(root, { recursive: true });
  return root;
}

/** Create a disk-backed temporary directory with automatic exit/signal cleanup unless `keep` is set. */
export function mkDiskTempDir(prefix: string, keep = false): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(diskTmpDir(), prefix));
  if (!keep) {
    installCleanupHooks();
    registeredDirs.add(dir);
  }
  return {
    dir,
    cleanup: () => {
      registeredDirs.delete(dir);
      if (!keep) rmSync(dir, { recursive: true, force: true });
    },
  };
}
