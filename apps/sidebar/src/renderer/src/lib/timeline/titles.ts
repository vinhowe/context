// Single canonical live-title resolver for timeline surfaces (Agent threads, Outliner notes, Canvas boards, Terminals).
// Live store data always wins; cached link titles act only as an offline fallback and never leak raw opaque IDs.
import type { AgentTerminalSummary, AgentThreadSummary } from "@context/agents";
import type { CanvasBoardOption, OutlinerThreadOption, PaneSurface } from "./types";
import { agentWorkspaceKey, canvasWorkspaceKey, outlinerWorkspaceKey, terminalWorkspaceKey } from "./workspace";

/**
 * Single authoritative capability check for inline surface renaming:
 * durable surfaces propagate renames back to their owning store; terminals persist custom names
 * in workspace state (clearing restores the live process/shell title); browser tabs reflect live page titles.
 */
export function isSurfaceRenamable(surface: PaneSurface): boolean {
  switch (surface.kind) {
    case "agent":
    case "outliner":
    case "canvas":
    case "terminal":
      return true;
    case "browser":
    case "picker":
      return false;
  }
}

export interface LiveTitleSources {
  readonly agentThreads: readonly AgentThreadSummary[];
  readonly outlinerThreads: readonly OutlinerThreadOption[];
  readonly canvasBoards: readonly CanvasBoardOption[];
  readonly terminals?: readonly AgentTerminalSummary[];
}

const RAW_ULID_RE = /^[0-9A-HJKMNP-TV-Z]{20,}$/;
const RAW_REF_RE = /^\[\[[0-9A-HJKMNP-TV-Z]{16,}\]\]$/;

/** True when a cached title is actually an opaque internal ID (e.g. `thread:...`, `brd_...`, or a bare ULID). */
export function isOpaqueRawId(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0) return true;
  if (trimmed.startsWith("thread:") || trimmed.startsWith("brd_")) return true;
  return RAW_ULID_RE.test(trimmed) || RAW_REF_RE.test(trimmed);
}

/** Prefer live title from the owning store; fall back to non-opaque cached title, then a clean plain-word label. */
export function resolveDisplayTitle(
  liveTitle: string | undefined,
  cachedTitle: string | undefined,
  fallback: string,
): string {
  const live = liveTitle?.trim();
  if (live && !isOpaqueRawId(live)) return live;
  const cached = cachedTitle?.trim();
  if (cached && !isOpaqueRawId(cached)) return cached;
  return fallback;
}

function setLiveTitle(titles: Map<string, string>, key: string, rawTitle: string): void {
  const live = rawTitle.trim();
  if (live && !isOpaqueRawId(live)) titles.set(key, live);
}

/** Build a canonical surfaceKey -> live title map from the owning surface stores. */
export function buildLiveTitleMap(sources: LiveTitleSources): ReadonlyMap<string, string> {
  const titles = new Map<string, string>();
  for (const a of sources.agentThreads) setLiveTitle(titles, agentWorkspaceKey(a.environmentId, a.threadId), a.title);
  for (const o of sources.outlinerThreads) setLiveTitle(titles, outlinerWorkspaceKey(o.id), o.title);
  for (const c of sources.canvasBoards) setLiveTitle(titles, canvasWorkspaceKey(c.id), c.title);
  for (const t of sources.terminals ?? []) {
    setLiveTitle(titles, terminalWorkspaceKey(t.environmentId, t.threadId, t.terminalId), t.title);
  }
  return titles;
}
