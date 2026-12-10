// Lightweight main-process search autocomplete suggestions for the address bar omnibox.
const SUGGEST_ENDPOINT = "https://suggestqueries.google.com/complete/search?client=chrome&q=";
const SUGGEST_TIMEOUT_MS = 1400;
const MAX_SUGGESTIONS = 5;

function parseSuggestPayload(payload: unknown): string[] {
  if (!Array.isArray(payload) || !Array.isArray(payload[1])) return [];
  const out: string[] = [];
  for (const item of payload[1]) {
    if (typeof item === "string" && item.trim().length > 0) out.push(item.trim());
    if (out.length >= MAX_SUGGESTIONS) break;
  }
  return out;
}

export async function fetchSearchSuggestions(rawQuery: string): Promise<string[]> {
  const query = rawQuery.trim();
  if (query.length < 2 || query.length > 120) return [];
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(query)) return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SUGGEST_TIMEOUT_MS);
  timer.unref();
  try {
    const res = await fetch(`${SUGGEST_ENDPOINT}${encodeURIComponent(query)}`, {
      signal: controller.signal,
      headers: { accept: "application/json" },
    });
    if (!res.ok) return [];
    return parseSuggestPayload((await res.json()) as unknown);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}
