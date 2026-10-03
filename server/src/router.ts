// The router is a note, not server code. A single note carrying `input: true` frontmatter
// holds the routing prose — the decisions about what typed input becomes (a recorded thought,
// an opened note, a proposed spec…). Bar input starts a run focused on it. Because the prose
// lives in the vault, you change how the bar behaves by editing a note in Obsidian, not by
// redeploying. Singleton by design: zero or many `input: true` notes is a lint condition.

import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { readFrontmatter } from "./scheduler/frontmatter.js";
import { config } from "./config.js";
import { sole } from "./narrow.js";

const IGNORE_DIRS = new Set([".obsidian", ".git", ".trash", "node_modules"]);
const ROUTER_SEED_PATH = "_router.md";

export interface RouterNote {
  path: string;
  /** The note body with its frontmatter stripped — the routing instructions. */
  prose: string;
}

export type RouterResult =
  | { ok: true; router: RouterNote }
  | { ok: false; kind: "none" | "multiple"; paths: string[] };

/** A note body with its leading YAML frontmatter block removed. */
export function stripFrontmatter(content: string): string {
  return content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").trim();
}

async function scanInputNotes(): Promise<{ path: string; content: string }[]> {
  const out: { path: string; content: string }[] = [];
  const walk = async (dir: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (e.name.startsWith(".") || IGNORE_DIRS.has(e.name)) continue;
        await walk(join(dir, e.name));
      } else if (e.isFile() && e.name.endsWith(".md")) {
        const abs = join(dir, e.name);
        let content: string;
        try {
          content = await readFile(abs, "utf8");
        } catch {
          continue;
        }
        if (readFrontmatter(content).input === "true") {
          out.push({ path: relative(config.vaultDir, abs), content });
        }
      }
    }
  };
  await walk(config.vaultDir);
  return out;
}

/** Find the singleton `input: true` router note. Zero or many is a lint condition. */
export async function findRouter(): Promise<RouterResult> {
  const matches = await scanInputNotes();
  const m = sole(matches);
  if (m) {
    return { ok: true, router: { path: m.path, prose: stripFrontmatter(m.content) } };
  }
  return { ok: false, kind: matches.length === 0 ? "none" : "multiple", paths: matches.map((m) => m.path) };
}

/** Seed a default router note if none exists. Returns the router's vault-relative path,
 *  or null if multiple already exist (can't auto-resolve — surface the lint to the user). */
export async function ensureRouter(): Promise<string | null> {
  const found = await findRouter();
  if (found.ok) return found.router.path;
  if (found.kind === "multiple") return null;
  await writeFile(join(config.vaultDir, ROUTER_SEED_PATH), DEFAULT_ROUTER, "utf8");
  return ROUTER_SEED_PATH;
}

const DEFAULT_ROUTER = `---
input: true
---
# Router

I type into the command bar; you route what I say. You have tools — call them, don't describe the action in prose. Decide what my input needs:

- **Question / request for information** (e.g. "what are my todos?") — answer directly from the relevant note(s) in your reply. Edit nothing.
- **A thought to record, or an instruction with an obvious home** — make the minimal edit to record it; freeform thoughts go under a sensible heading in today's daily note. Preserve everything else.
- **Open an existing note** — call \`open_note\` with its vault-relative path (you may \`ls\` to find it).
- **Create a new note** — call \`propose_note\` with \`path\` and \`title\`; I confirm before it's created.
- **Move / relocate a note** — call \`propose_move\` with \`from\` and \`to\` (keep the same filename); I confirm.
- **A reminder, recurring task, or anything on a schedule** — call \`propose_spec\` with \`path\` (e.g. \`specs/<name>.md\`), a one-line \`summary\`, and \`content\`: the full spec note — a \`wake:\` frontmatter (computed with the shell, never guessed) plus prose telling the future run to call \`notify\`. Say whether it's one-shot or recurring. I confirm.

When genuinely ambiguous, prefer answering over editing.
`;
