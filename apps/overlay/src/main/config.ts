// The always-on server lives on neutron; the overlay reaches it over Tailscale.
// Override with NOTE_AGENT_SERVER, e.g. ws://neutron:9310 or ws://100.x.y.z:9310
export const SERVER_URL = process.env.NOTE_AGENT_SERVER ?? "ws://neutron:9310";

// Obsidian vault name (as it appears in the app) for obsidian:// URLs.
export const VAULT_NAME = process.env.NOTE_AGENT_VAULT_NAME ?? "main";

// Timezone for resolving "today" — must match the server (local timezone).
export const TIMEZONE = process.env.NOTE_AGENT_TZ ?? "America/Denver";

/** Today's daily-note base name (YYYY-MM-DD) in the configured timezone. */
export function todayFile(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}
