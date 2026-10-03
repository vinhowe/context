import { readFile, writeFile, access, mkdir, rename } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join, isAbsolute, dirname } from "node:path";
import type { NoteTarget } from "@note-agent/shared";
import { config, todayStr } from "./config.js";
import { ensureDailyNote, isDailyNoteRel } from "./daily-note.js";
import { errorCode } from "./narrow.js";

function ensureMd(p: string): string {
  return p.endsWith(".md") ? p : `${p}.md`;
}

export function sha256(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

/** Resolve a NoteTarget to an absolute path on disk. `today` -> vault/<YYYY-MM-DD>.md */
export function resolveNotePath(target: NoteTarget): string {
  if (target.kind === "today") {
    return join(config.vaultDir, `${todayStr()}.md`);
  }
  // NOTES.md (the editing-policy doc) lives in the repo, not the vault.
  if (target.path === "NOTES.md") return config.notesPolicyPath;
  return isAbsolute(target.path) ? target.path : join(config.vaultDir, target.path);
}

/** Working root the agent should use for a given target. */
export function workingDirFor(target: NoteTarget): string {
  if (target.kind === "path" && target.path === "NOTES.md") {
    return join(config.notesPolicyPath, "..");
  }
  return config.vaultDir;
}

export interface Snapshot {
  content: string;
  sha: string;
}

/** Read current content + hash. A missing note reads as empty (today's daily note is always
 *  created ahead of a run — see daily-note.ts — so this only happens for other targets). */
export async function snapshot(notePath: string): Promise<Snapshot> {
  try {
    const content = await readFile(notePath, "utf8");
    return { content, sha: sha256(content) };
  } catch (err) {
    if (errorCode(err) === "ENOENT") return { content: "", sha: sha256("") };
    throw err;
  }
}

/** Whether the note on disk still matches the hash we last wrote (else: user/sync touched it). */
export async function isClean(notePath: string, expectedSha: string): Promise<boolean> {
  const snap = await snapshot(notePath);
  return snap.sha === expectedSha;
}

/**
 * Restore a note to a known baseline — but only if it hasn't drifted from `guardSha`
 * since we last wrote it. Returns false (refuses) if dirty, protecting manual edits.
 */
export async function revertTo(
  notePath: string,
  baselineContent: string,
  guardSha: string,
): Promise<boolean> {
  if (!(await isClean(notePath, guardSha))) return false;
  await writeFile(notePath, baselineContent, "utf8");
  return true;
}

/**
 * Create a note at a vault-relative path with a title heading, creating folders as
 * needed. Never overwrites an existing note. Returns the vault-relative path.
 */
export async function createNote(vaultRelPath: string, title: string): Promise<string> {
  const rel = vaultRelPath.endsWith(".md") ? vaultRelPath : `${vaultRelPath}.md`;
  // A daily note has one creator and one shape: the template, never `# title`.
  if (isDailyNoteRel(rel)) {
    await ensureDailyNote({ date: rel.slice(0, -3) });
    return rel;
  }
  const abs = isAbsolute(rel) ? rel : join(config.vaultDir, rel);
  await mkdir(dirname(abs), { recursive: true });
  if (!(await noteExists(abs))) {
    await writeFile(abs, `# ${title}\n`, "utf8");
  }
  return rel;
}

/**
 * Move a note to a different vault-relative path (folder change), creating the
 * destination folder. No-op if the source is missing or the destination exists.
 * Returns the normalized {from, to}.
 */
export async function moveNote(fromRel: string, toRel: string): Promise<{ from: string; to: string }> {
  const from = ensureMd(fromRel);
  const to = ensureMd(toRel);
  const fromAbs = isAbsolute(from) ? from : join(config.vaultDir, from);
  const toAbs = isAbsolute(to) ? to : join(config.vaultDir, to);
  await mkdir(dirname(toAbs), { recursive: true });
  if ((await noteExists(fromAbs)) && !(await noteExists(toAbs))) {
    await rename(fromAbs, toAbs);
  }
  return { from, to };
}

export async function noteExists(notePath: string): Promise<boolean> {
  try {
    await access(notePath);
    return true;
  } catch {
    return false;
  }
}
