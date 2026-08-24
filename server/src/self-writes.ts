// Machine-write registry: every write the system itself makes to the vault records the
// content-hash it produced, so the watcher can tell the system's own work from a hand
// edit. Anything the watcher sees that ISN'T here is yours (typed locally or synced in
// from another device — same thing), and that's what feeds the settle→propose pipeline.

import { createHash } from "node:crypto";

const lastMachineSha = new Map<string, string>();

export function contentSha(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

/** Record that the system wrote this content to this vault-relative path. */
export function recordSelfWrite(relPath: string, content: string): void {
  lastMachineSha.set(relPath, contentSha(content));
}

/** Is this observed change just our own write landing on disk? */
export function isSelfWrite(relPath: string, sha: string): boolean {
  return lastMachineSha.get(relPath) === sha;
}
