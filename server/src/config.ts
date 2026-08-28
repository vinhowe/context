import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HOME = homedir();
const srcDir = dirname(fileURLToPath(import.meta.url));
const serverDir = join(srcDir, "..");
const repoRoot = join(serverDir, "..");
const vaultDir = process.env.NOTE_AGENT_VAULT ?? join(HOME, "obsidian", "main");

export const config = {
  /** WebSocket port the overlay connects to (over Tailscale). Distinct from the old server's 9300. */
  port: Number(process.env.NOTE_AGENT_PORT ?? 9310),

  /** Obsidian vault root on neutron; `ob` continuous-sync propagates edits to other devices. */
  vaultDir,

  /** Isolated Codex home: sessions/config/history separate from the user's normal Codex work. */
  codexHome:
    process.env.NOTE_AGENT_CODEX_HOME ??
    join(HOME, ".local", "share", "note-agent", "codex"),

  /** Where run records + snapshots live. Persisted forever (gitignored). */
  dataDir: process.env.NOTE_AGENT_DATA ?? join(repoRoot, "server", ".data"),

  /** Note-editing meta-principles injected into every run. Maintained in-repo. */
  notesPolicyPath: join(repoRoot, "NOTES.md"),

  /** Timezone for resolving "today" -> daily note filename (local timezone). */
  timezone: process.env.NOTE_AGENT_TZ ?? "America/Denver",

  /** Daily note filename format is bare ISO date at vault root: YYYY-MM-DD.md */
  model: process.env.NOTE_AGENT_MODEL ?? "gpt-5.5",

  /** Recency window: the agent's self-reported `wrap_up` recap line. Off by default so the
   *  deterministic version (effects from events + truncated last message) can be judged on
   *  its own first; set NOTE_AGENT_WRAP_UP=1 to register the tool and ask for the recap. */
  wrapUp: process.env.NOTE_AGENT_WRAP_UP === "1",

  /** MCP tool bridge Codex connects to (run via tsx). Configured per-exec with the run id. */
  mcpBridgeCommand: join(serverDir, "node_modules", ".bin", "tsx"),
  mcpBridgeScript: join(srcDir, "mcp-bridge.ts"),

  /** Inbound email channel: poll Cloudflare KV (filled by the email-worker deploy) for
   *  messages the Worker stashed, and route each one like bar input. */
  cloudflare: {
    tokenPath: process.env.NOTE_AGENT_CF_TOKEN_PATH ?? join(HOME, ".cf-token"),
    accountId: process.env.NOTE_AGENT_CF_ACCOUNT ?? "",
    kvNamespaceId: process.env.NOTE_AGENT_CF_KV ?? "",
  },
  emailPollMs: Number(process.env.NOTE_AGENT_EMAIL_POLL_MS ?? 20000),
  emailSeenPath: join(process.env.NOTE_AGENT_DATA ?? join(repoRoot, "server", ".data"), "email-seen.json"),
} as const;

/** Current date as YYYY-MM-DD in the configured timezone. */
export function todayStr(now = new Date()): string {
  // en-CA yields ISO-style YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: config.timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}
