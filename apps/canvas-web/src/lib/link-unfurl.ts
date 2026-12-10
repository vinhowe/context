import type { EditorView } from "@codemirror/view";
import { canvasApiUrl } from "./host-config.ts";
import type { CanvasBridge } from "./wasm/bridge.ts";
import { canvasCall } from "./wasm/client-delegates.ts";

interface LinkUnfurlMetadata {
  url: string;
  host: string;
  title: string | null;
  description: string | null;
  provider: string | null;
  favicon_blob: string | null;
  favicon_mime: string | null;
  thumbnail_blob: string | null;
  thumbnail_mime: string | null;
}

/** Return the trimmed `http(s)` URL if `raw` is a single bare URL without surrounding prose. */
export function extractBareHttpUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  if (!trimmed.startsWith("https://") && !trimmed.startsWith("http://")) return null;
  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol !== "https:" && parsed.protocol !== "http:") || !parsed.hostname.includes(".")) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

function hostFromUrl(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function optString(v: unknown): string | null {
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
}

/** Fetch site-direct OpenGraph/title/favicon/thumbnail metadata via `POST /api/unfurl`. */
async function fetchLinkUnfurl(url: string, fetchImpl: typeof fetch = fetch): Promise<LinkUnfurlMetadata | null> {
  try {
    const res = await fetchImpl(canvasApiUrl("/api/unfurl"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
    });
    if (!res.ok) return null;
    const raw = (await res.json()) as Record<string, unknown>;
    return {
      url: optString(raw.url) ?? url,
      host: optString(raw.host) ?? hostFromUrl(url),
      title: optString(raw.title),
      description: optString(raw.description),
      provider: optString(raw.provider),
      favicon_blob: optString(raw.favicon_blob),
      favicon_mime: optString(raw.favicon_mime),
      thumbnail_blob: optString(raw.thumbnail_blob),
      thumbnail_mime: optString(raw.thumbnail_mime),
    };
  } catch {
    return null;
  }
}

/** Optimistically create a `LinkUnfurl` card for a pasted bare URL and hydrate metadata asynchronously. */
export function pasteBareUrlToCanvas(args: {
  url: string;
  bridge: CanvasBridge;
  isGuest: boolean;
  onCommitted: () => void;
  isStillActive: () => boolean;
  fetchImpl?: typeof fetch | undefined;
}): void {
  const host = hostFromUrl(args.url);
  const nodeId = canvasCall<string | null>(
    args.bridge.canvas,
    "create_link_unfurl",
    { url: args.url, title: host, provider: host },
    null,
  );
  if (!nodeId) return;
  args.onCommitted();
  if (args.isGuest) return;
  void fetchLinkUnfurl(args.url, args.fetchImpl).then((meta) => {
    if (!meta || !args.isStillActive()) return;
    const updated = canvasCall<boolean>(
      args.bridge.canvas,
      "update_link_unfurl",
      {
        node_id: nodeId,
        title: meta.title,
        description: meta.description,
        provider: meta.provider ?? meta.host,
        favicon_blob: meta.favicon_blob,
        favicon_mime: meta.favicon_mime,
        thumbnail_blob: meta.thumbnail_blob,
        thumbnail_mime: meta.thumbnail_mime,
      },
      false,
    );
    if (updated) args.onCommitted();
  });
}

/** Handle pasting a bare `http(s)` URL inside an editing card as `[Title](url)` (or `[selected](url)`). */
export function handleEditorUrlPaste(view: EditorView, pastedRaw: string): boolean {
  const url = extractBareHttpUrl(pastedRaw);
  if (!url) return false;
  const sel = view.state.selection.main;
  const selected = view.state.sliceDoc(sel.from, sel.to).trim();
  const label = selected.length > 0 ? selected : hostFromUrl(url);
  const safeLabel = label.replace(/[[\]]/g, "");
  const placeholder = `[${safeLabel}](${url})`;
  view.dispatch({
    changes: { from: sel.from, to: sel.to, insert: placeholder },
    selection: { anchor: sel.from + placeholder.length },
  });
  if (selected.length === 0) {
    const insertFrom = sel.from;
    void fetchLinkUnfurl(url).then((meta) => {
      if (!meta?.title) return;
      const curDoc = view.state.doc.toString();
      if (curDoc.slice(insertFrom, insertFrom + placeholder.length) !== placeholder) return;
      const nextLabel = meta.title.replace(/[[\]]/g, "").trim();
      if (!nextLabel || nextLabel === safeLabel) return;
      const upgraded = `[${nextLabel}](${url})`;
      view.dispatch({
        changes: { from: insertFrom, to: insertFrom + placeholder.length, insert: upgraded },
      });
    });
  }
  return true;
}
