// Shared Chrome-style URL classification & normalization used by both the main-process browser
// address bar and the unified Cmd+T command palette so both agree 100% on links vs searches.
import { FILENAME_TLD_COLLISIONS, IANA_TLD_SET } from "./iana-tlds";

export const DEFAULT_BROWSER_URL = "https://www.google.com";

export type BrowserInputClassification =
  | { readonly kind: "url"; readonly url: string; readonly reason: string }
  | { readonly kind: "search"; readonly query: string };

const KNOWN_SCHEMES = new Set([
  "http:",
  "https:",
  "file:",
  "about:",
  "chrome:",
  "chrome-extension:",
  "data:",
  "blob:",
  "mailto:",
  "tel:",
  "slack:",
  "vscode:",
  "zoommtg:",
  "facetime:",
  "maps:",
]);

const LOCALHOST_RE = /^localhost(?::\d+)?(?:[/?#].*)?$/i;
const IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?(?:[/?#].*)?$/;
const IPV6_RE = /^\[[0-9a-f:]+\](?::\d+)?(?:[/?#].*)?$/i;
const HOST_PORT_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9-]+)*:\d+(?:[/?#].*)?$/i;
const DOMAIN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i;

function isValidIpv4Host(raw: string): boolean {
  const host = raw.split(/[:/?#]/)[0] ?? "";
  const octets = host.split(".");
  return octets.length === 4 && octets.every((o) => Number(o) >= 0 && Number(o) <= 255);
}

function classifyExplicitTarget(trimmed: string): BrowserInputClassification | null {
  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*:)/.exec(trimmed)?.[1]?.toLowerCase();
  if (scheme && KNOWN_SCHEMES.has(scheme)) return { kind: "url", url: trimmed, reason: scheme.slice(0, -1) };
  if (LOCALHOST_RE.test(trimmed)) return { kind: "url", url: `http://${trimmed}`, reason: "localhost" };
  if ((IPV4_RE.test(trimmed) && isValidIpv4Host(trimmed)) || IPV6_RE.test(trimmed)) {
    return { kind: "url", url: `http://${trimmed}`, reason: "ip" };
  }
  if (HOST_PORT_RE.test(trimmed)) return { kind: "url", url: `http://${trimmed}`, reason: "host:port" };
  return null;
}

function classifyDomainLabels(
  trimmed: string,
  labels: readonly string[],
  hasPath: boolean,
): BrowserInputClassification {
  if (labels.length < 2 || !labels.every((l) => DOMAIN_LABEL_RE.test(l))) {
    return { kind: "search", query: trimmed };
  }
  const tld = (labels[labels.length - 1] ?? "").toLowerCase();
  if (!IANA_TLD_SET.has(tld) || (FILENAME_TLD_COLLISIONS.has(tld) && !hasPath)) {
    return { kind: "search", query: trimmed };
  }
  return { kind: "url", url: `https://${trimmed}`, reason: `.${tld}` };
}

function classifyHostname(trimmed: string): BrowserInputClassification {
  const hostPart = trimmed.split(/[/?#]/)[0] ?? "";
  const hasPath = trimmed.includes("/");
  if (!hostPart || hostPart.startsWith(".") || hostPart.endsWith(".")) {
    return { kind: "search", query: trimmed };
  }
  if (hasPath && DOMAIN_LABEL_RE.test(hostPart)) {
    return { kind: "url", url: `http://${trimmed}`, reason: "shortlink" };
  }
  return classifyDomainLabels(trimmed, hostPart.split("."), hasPath);
}

/**
 * Classifies omnibox/address-bar text as an unambiguous navigable URL vs a search query.
 * Recognizes explicit schemes, localhost, IPv4/IPv6, host:port, shortlink host/path, and any
 * valid domain ending in an active IANA TLD (e.g. `vin.how`, `howe.vin`, `stripe.com`), while
 * keeping filenames (`model.ts`, `README.md`, `App.svelte`) as search queries.
 */
export function classifyBrowserInput(raw: string): BrowserInputClassification {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return { kind: "search", query: trimmed };
  return classifyExplicitTarget(trimmed) ?? classifyHostname(trimmed);
}

/** Normalize an omnibox or address-bar string into a loadable URL (falling back to Google search). */
export function normalizeBrowserUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return DEFAULT_BROWSER_URL;
  const classified = classifyBrowserInput(trimmed);
  if (classified.kind === "url") return classified.url;
  return `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`;
}

/** Canonical comparison key for deduplicating an input URL against already-open tabs. */
export function normalizedUrlMatchKey(url: string): string {
  return url
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/^www\./i, "")
    .replace(/\/+$/, "")
    .toLowerCase();
}
