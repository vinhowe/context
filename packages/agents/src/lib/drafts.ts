/**
 * Persisted input drafts for `@context/agents`: composer prompts (per thread / new thread) and
 * the IssuesView prompt bar (new / edit / reject / note, including details, flags, and screenshots).
 *
 * Keeps an in-memory cache synced to `localStorage` so drafts survive switching views AND full
 * page refreshes without ever throwing when storage is unavailable or full.
 */
import { base64ToBytes, bytesToBase64, type NormBox, type ShotMode } from "@context/dev-review";
import type { IssueAttachment } from "@context/issues/core";
import { readStorageJson, removeStorage, writeStorage } from "@context/ui/storage";

import { normalizeIssueApp, type IssueAppId } from "./issueApps";
import { formatIssueCommitText } from "./issueCommit";
import type { IssuePromptMode, PromptImage } from "./issues-helpers";

export interface IssuePromptDraft {
  readonly mode: IssuePromptMode;
  readonly text: string;
  readonly app: IssueAppId | null;
  readonly later: boolean;
  readonly createMore: boolean;
  readonly blockedBySelected: boolean;
  readonly image: PromptImage | null;
  readonly attachments?: readonly IssueAttachment[] | undefined;
  readonly boxes: readonly NormBox[];
  readonly shotMode: ShotMode;
}

const COMPOSER_KEY = "context-agents:composer-drafts";
const ISSUE_PROMPT_KEY = "context-agents:issue-prompt";
const MAX_COMPOSER_DRAFTS = 50;
const DRAFT_FLUSH_DELAY_MS = 250;

let composerCache: Map<string, string> | null = null;
let issuePromptCache: IssuePromptDraft | null | undefined;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let flushPending = false;
let unloadBound = false;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const str = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback);
const bool = (v: unknown, fallback = false): boolean => (typeof v === "boolean" ? v : fallback);

function loadComposerMap(): Map<string, string> {
  if (composerCache !== null) return composerCache;
  const map = new Map<string, string>();
  const parsed = readStorageJson(COMPOSER_KEY);
  if (isRecord(parsed)) {
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string" && v.trim() !== "") map.set(k, v);
    }
  }
  composerCache = map;
  return map;
}

function saveComposerMap(map: Map<string, string>): void {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  flushPending = false;
  while (map.size > MAX_COMPOSER_DRAFTS) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
  if (map.size === 0) removeStorage(COMPOSER_KEY);
  else writeStorage(COMPOSER_KEY, JSON.stringify(Object.fromEntries(map)));
}

function bindFlushOnUnload(): void {
  if (unloadBound || typeof window === "undefined") return;
  unloadBound = true;
  window.addEventListener("pagehide", flushComposerDrafts);
  window.addEventListener("beforeunload", flushComposerDrafts);
}

/** Synchronously flushes any debounced composer draft edits to `localStorage`. */
export function flushComposerDrafts(): void {
  if (!flushPending || composerCache === null) return;
  saveComposerMap(composerCache);
}

export function getComposerDraft(key: string): string {
  return loadComposerMap().get(key) ?? "";
}

function writeComposerCache(key: string, text: string): Map<string, string> | null {
  const map = loadComposerMap();
  if (text.trim() === "") {
    if (!map.delete(key)) return null;
  } else {
    // Re-insert so recently edited drafts stay at the end (LRU order).
    map.delete(key);
    map.set(key, text);
  }
  return map;
}

export function setComposerDraft(key: string, text: string): void {
  const map = writeComposerCache(key, text);
  if (map) saveComposerMap(map);
}

/** Updates the in-memory draft synchronously and debounces `localStorage` serialization. */
export function scheduleComposerDraft(key: string, text: string): void {
  const map = writeComposerCache(key, text);
  if (!map) return;
  flushPending = true;
  bindFlushOnUnload();
  if (flushTimer !== null) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => {
    flushTimer = null;
    if (flushPending && composerCache !== null) saveComposerMap(composerCache);
  }, DRAFT_FLUSH_DELAY_MS);
}

export function deleteComposerDraft(key: string): void {
  const map = loadComposerMap();
  if (map.delete(key)) saveComposerMap(map);
}

function parseBlocker(raw: unknown): { readonly id: string; readonly title: string } | undefined {
  if (!isRecord(raw) || typeof raw.id !== "string" || typeof raw.title !== "string") return undefined;
  return { id: raw.id, title: raw.title };
}

function parseNewPromptMode(raw: Record<string, unknown>): IssuePromptMode {
  const blocker = parseBlocker(raw.blocker);
  const defaultApp = normalizeIssueApp(typeof raw.defaultApp === "string" ? raw.defaultApp : null);
  return {
    kind: "new",
    defaultLater: bool(raw.defaultLater),
    ...(defaultApp ? { defaultApp } : {}),
    ...(blocker ? { blocker } : {}),
    ...(typeof raw.defaultBlocked === "boolean" ? { defaultBlocked: raw.defaultBlocked } : {}),
  };
}

function parsePromptMode(raw: unknown): IssuePromptMode | null {
  if (!isRecord(raw)) return null;
  if (raw.kind === "new") return parseNewPromptMode(raw);
  if (typeof raw.issueId !== "string" || typeof raw.title !== "string") return null;
  if (raw.kind === "edit") {
    const app = normalizeIssueApp(typeof raw.app === "string" ? raw.app : null);
    return {
      kind: "edit",
      issueId: raw.issueId,
      title: raw.title,
      body: str(raw.body),
      ...(app ? { app } : {}),
    };
  }
  if (raw.kind === "reject") return { kind: "reject", issueId: raw.issueId, title: raw.title };
  if (raw.kind === "note") return { kind: "note", issueId: raw.issueId, title: raw.title };
  return null;
}

function parseBoxes(raw: unknown): NormBox[] {
  if (!Array.isArray(raw)) return [];
  const boxes: NormBox[] = [];
  for (const item of raw) {
    if (
      isRecord(item) &&
      typeof item.x === "number" &&
      typeof item.y === "number" &&
      typeof item.w === "number" &&
      typeof item.h === "number"
    ) {
      boxes.push({ x: item.x, y: item.y, w: item.w, h: item.h });
    }
  }
  return boxes;
}

function parseImage(raw: unknown): PromptImage | null {
  if (!isRecord(raw) || typeof raw.base64 !== "string" || typeof raw.ext !== "string") return null;
  const bytes = base64ToBytes(raw.base64);
  return bytes ? { bytes, ext: raw.ext } : null;
}

function parseAttachments(raw: unknown): IssueAttachment[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: IssueAttachment[] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item.sha !== "string" || typeof item.ext !== "string") continue;
    out.push(
      typeof item.caption === "string"
        ? { sha: item.sha, ext: item.ext, caption: item.caption }
        : { sha: item.sha, ext: item.ext },
    );
  }
  return out.length > 0 ? out : undefined;
}

function parseIssuePromptDraft(raw: unknown): IssuePromptDraft | null {
  if (!isRecord(raw)) return null;
  const mode = parsePromptMode(raw.mode);
  if (!mode) return null;
  const shotMode: ShotMode = raw.shotMode === "crop" ? "crop" : "highlight";
  const text = typeof raw.text === "string" ? raw.text : formatIssueCommitText(str(raw.title), str(raw.body));
  const attachments = parseAttachments(raw.attachments);
  return {
    mode,
    text,
    app: normalizeIssueApp(typeof raw.app === "string" ? raw.app : null),
    later: bool(raw.later),
    createMore: bool(raw.createMore),
    blockedBySelected: bool(raw.blockedBySelected),
    image: parseImage(raw.image),
    ...(attachments ? { attachments } : {}),
    boxes: parseBoxes(raw.boxes),
    shotMode,
  };
}

function serializeIssuePromptDraft(draft: IssuePromptDraft, includeImage: boolean): string {
  return JSON.stringify({
    mode: draft.mode,
    text: draft.text,
    app: draft.app,
    later: draft.later,
    createMore: draft.createMore,
    blockedBySelected: draft.blockedBySelected,
    image: includeImage && draft.image ? { base64: bytesToBase64(draft.image.bytes), ext: draft.image.ext } : null,
    ...(draft.attachments?.length ? { attachments: draft.attachments } : {}),
    boxes: includeImage && draft.image ? draft.boxes : [],
    shotMode: draft.shotMode,
  });
}

export function getIssuePromptDraft(): IssuePromptDraft | null {
  if (issuePromptCache !== undefined) return issuePromptCache;
  issuePromptCache = parseIssuePromptDraft(readStorageJson(ISSUE_PROMPT_KEY));
  return issuePromptCache;
}

export function setIssuePromptDraft(draft: IssuePromptDraft | null): void {
  issuePromptCache = draft;
  if (draft === null) {
    removeStorage(ISSUE_PROMPT_KEY);
    return;
  }
  if (!writeStorage(ISSUE_PROMPT_KEY, serializeIssuePromptDraft(draft, true)) && draft.image) {
    // Image exceeded storage quota: keep full draft in memory and persist all text/options.
    writeStorage(ISSUE_PROMPT_KEY, serializeIssuePromptDraft(draft, false));
  }
}

export function hasIssuePromptContent(draft: {
  readonly text: string;
  readonly image: PromptImage | null;
  readonly attachments?: readonly { readonly sha: string; readonly ext: string }[] | undefined;
}): boolean {
  return draft.text.trim() !== "" || draft.image !== null || (draft.attachments?.length ?? 0) > 0;
}

/** Resets in-memory caches so tests can simulate a fresh page reload. */
export function resetDraftCachesForTest(): void {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  flushPending = false;
  composerCache = null;
  issuePromptCache = undefined;
}
