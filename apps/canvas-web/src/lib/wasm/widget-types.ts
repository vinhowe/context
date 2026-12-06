import { staticCall } from "./client-delegates.ts";
import type { VisibleWidget } from "./generated-dtos.ts";

export type { VisibleWidget };

/** True when a projected widget has non-empty HTML content (either cached hash or inline string). */
export function hasWidgetHtml(w: Pick<VisibleWidget, "html_hash" | "html">): boolean {
  return (typeof w.html_hash === "number" && w.html_hash > 0) || Boolean(w.html?.trim());
}

const RASTER_SNAPSHOT_PREFIX = /^data:image\/(?:png|jpeg|webp|avif);base64,/i;

/** True when a projected widget already has a renderable raster snapshot persisted in Rust. */
export function hasWidgetSnapshot(w: Pick<VisibleWidget, "has_snapshot" | "snapshot_data_url">): boolean {
  return (
    w.has_snapshot === true ||
    (typeof w.snapshot_data_url === "string" && RASTER_SNAPSHOT_PREFIX.test(w.snapshot_data_url))
  );
}

export interface WidgetRuntimeCommit {
  nodeId: string;
  snapshotDataUrl?: string | null | undefined;
  errorMessage?: string | null | undefined;
}

export type WidgetPostMessage =
  | { type: "ready" }
  | { type: "widgetState"; stateJson: string; summary?: string | undefined }
  | { type: "snapshot"; dataUrl: string }
  | { type: "error"; message: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** Validate that a widget snapshot data URL is a safe, bounded PNG/JPEG/WEBP or non-script inline SVG payload. */
export function isSafeImageDataUrl(url: string): boolean {
  return staticCall<boolean>("is_safe_widget_snapshot_url", { url });
}

function pickStateMessageWireFields(kind: string, raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { type: kind };
  if (typeof raw.stateJson === "string") out.stateJson = raw.stateJson;
  else if (raw.state !== undefined) out.state = raw.state;
  if (typeof raw.summary === "string") out.summary = raw.summary;
  return out;
}

function pickWidgetMessageWireFields(kind: string, raw: Record<string, unknown>): Record<string, unknown> {
  if (kind === "widgetState" || kind === "state") return pickStateMessageWireFields(kind, raw);
  if (kind === "snapshot") {
    return typeof raw.dataUrl === "string" ? { type: "snapshot", dataUrl: raw.dataUrl } : { type: "snapshot" };
  }
  if (kind === "error") {
    return typeof raw.message === "string" ? { type: "error", message: raw.message } : { type: "error" };
  }
  return { type: kind };
}

/** Parse and validate an untrusted `postMessage` payload from a sandboxed widget iframe via canonical Rust `canvas-client`. */
export function parseWidgetPostMessage(raw: unknown): WidgetPostMessage | null {
  if (!isRecord(raw)) return null;
  const kind = asString(raw.type);
  if (kind === null) return null;
  let encoded: string;
  try {
    encoded = JSON.stringify(pickWidgetMessageWireFields(kind, raw));
  } catch {
    return null;
  }
  try {
    const parsed = staticCall<WidgetPostMessage | null>("parse_widget_post_message", { raw_json: encoded });
    if (parsed?.type === "widgetState") {
      return { type: "widgetState", stateJson: parsed.stateJson, summary: parsed.summary };
    }
    return parsed;
  } catch {
    return null;
  }
}

function isVisibleWidget(raw: unknown): raw is VisibleWidget {
  return isRecord(raw) && typeof raw.node_id === "string" && typeof raw.bundle_id === "string";
}

/** Decode a `VisibleWidget[]` payload returned from trusted Rust WASM (`visible_widgets`). */
export function parseVisibleWidgets(raw: unknown): VisibleWidget[] {
  return Array.isArray(raw) ? raw.filter(isVisibleWidget) : [];
}

/** Decode an optional `VisibleWidget` returned from trusted Rust WASM (`active_widget_session`). */
export function parseActiveWidgetSession(raw: unknown): VisibleWidget | null {
  return isVisibleWidget(raw) ? raw : null;
}
