// Pure transcript parser and T3 orchestration-v2 SQLite importer (`historyOrigin: "v1_import"`).
// Mirrors vendor/t3code's ThreadImportService + importedHistory + ProjectionStore so imported
// Antigravity conversations render natively in @context/agents and receive automatic context
// handoff on their first T3 turn.
import type { DatabaseSync } from "node:sqlite";

import {
  createThreadWriteCursor,
  insertMessageRecords,
  insertThreadRecord,
  prepareBaseImportStatements,
  prepareExistingThread,
  runImportTransaction,
  type BaseImportStatements,
  type ImportedHistoryMessage,
} from "./t3-sqlite-import.ts";

const IMPORT_PREFIX = "antigravity-import:v1";

export type ImportedMessage = ImportedHistoryMessage;

export interface T3ImportThreadSpec {
  readonly conversationId: string;
  readonly projectId: string;
  readonly title: string;
  readonly providerInstanceId: string;
  readonly model: string;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
  readonly pinnedAt: string | null;
  readonly messages: readonly ImportedMessage[];
}

export interface T3WriteResult {
  readonly threadId: string;
  readonly status: "imported" | "replaced" | "skipped-exists" | "skipped-has-runs" | "skipped-empty";
  readonly messageCount: number;
}

interface RawTranscriptStep {
  readonly stepIndex: number;
  readonly source: string;
  readonly type: string;
  readonly createdAt: string;
  readonly content: string;
  readonly thinking: string;
}

/** Normalize Go/SQLite nanosecond timestamps (`2026-12-04 22:12:36.110555037+00:00`) to UTC ISO-8601. */
export function normalizeIsoTimestamp(raw: string | null | undefined, fallback?: string): string {
  if (raw) {
    const msSafe = raw
      .trim()
      .replace(" ", "T")
      .replace(/(\.\d{3})\d+/, "$1");
    const ms = Date.parse(msSafe);
    if (Number.isFinite(ms)) return new Date(ms).toISOString();
  }
  return fallback ?? new Date().toISOString();
}

/** Extract clean user prose from Antigravity's `<USER_REQUEST>` envelope. */
export function extractUserPrompt(raw: string): string {
  const match = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/u.exec(raw);
  if (match?.[1] !== undefined) return match[1].trim();
  return raw
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gu, "")
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gu, "")
    .trim();
}

function parseRawStep(line: string): RawTranscriptStep | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const r = parsed as Record<string, unknown>;
  if (typeof r.type !== "string" || typeof r.source !== "string") return null;
  return {
    stepIndex: typeof r.step_index === "number" ? r.step_index : 0,
    source: r.source,
    type: r.type,
    createdAt: normalizeIsoTimestamp(typeof r.created_at === "string" ? r.created_at : null),
    content: typeof r.content === "string" ? r.content : "",
    thinking: typeof r.thinking === "string" ? r.thinking : "",
  };
}

function stepToMessages(step: RawTranscriptStep, includeReasoning: boolean): ImportedMessage[] {
  if (step.type === "USER_INPUT" && step.source === "USER_EXPLICIT") {
    const text = extractUserPrompt(step.content);
    return text ? [{ role: "user", text, createdAt: step.createdAt }] : [];
  }
  if (step.type !== "PLANNER_RESPONSE" || step.source !== "MODEL") return [];
  const items: ImportedMessage[] = [];
  if (includeReasoning && step.thinking.trim()) {
    items.push({ role: "reasoning", text: step.thinking.trim(), createdAt: step.createdAt });
  }
  if (step.content.trim()) {
    items.push({ role: "assistant", text: step.content.trim(), createdAt: step.createdAt });
  }
  return items;
}

/** Parse Antigravity's `transcript_full.jsonl` / `transcript.jsonl` into T3 imported history items. */
export function parseAntigravityTranscript(
  jsonl: string,
  options: { readonly includeReasoning?: boolean } = {},
): ImportedMessage[] {
  const includeReasoning = options.includeReasoning === true;
  const steps = jsonl
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map(parseRawStep)
    .filter((step): step is RawTranscriptStep => step !== null)
    .toSorted((a, b) => a.stepIndex - b.stepIndex);
  return steps.flatMap((step) => stepToMessages(step, includeReasoning));
}

export function importedThreadIdFor(conversationId: string): string {
  return `thread:import:agy:${conversationId}`;
}

function writeSingleThread(
  db: DatabaseSync,
  stmts: BaseImportStatements,
  spec: T3ImportThreadSpec,
  replace: boolean,
): T3WriteResult {
  const threadId = importedThreadIdFor(spec.conversationId);
  if (spec.messages.length === 0) return { threadId, status: "skipped-empty", messageCount: 0 };
  const prior = prepareExistingThread(db, threadId, replace);
  if (prior === "skip-exists") return { threadId, status: "skipped-exists", messageCount: spec.messages.length };
  if (prior === "skip-runs") return { threadId, status: "skipped-has-runs", messageCount: spec.messages.length };

  const cursor = createThreadWriteCursor(db, threadId);
  insertThreadRecord(stmts, cursor, IMPORT_PREFIX, {
    threadId,
    projectId: spec.projectId,
    title: spec.title.trim() || "Imported Antigravity chat",
    createdBy: "user",
    defaultProvider: spec.providerInstanceId,
    providerInstanceId: spec.providerInstanceId,
    model: spec.model,
    branch: spec.branch,
    worktreePath: spec.worktreePath,
    activeProviderThreadId: null,
    createdAt: spec.createdAt,
    updatedAt: spec.updatedAt,
    archivedAt: spec.archivedAt,
    pinnedAt: spec.pinnedAt,
  });
  for (let i = 0; i < spec.messages.length; i += 1) {
    const msg = spec.messages[i];
    if (msg) insertMessageRecords(stmts, cursor, IMPORT_PREFIX, i, msg);
  }
  return { threadId, status: prior === "replaced" ? "replaced" : "imported", messageCount: spec.messages.length };
}

/** Atomically import one or more Antigravity conversations into T3's `statev2.sqlite`. */
export function writeT3ImportBatch(
  db: DatabaseSync,
  specs: readonly T3ImportThreadSpec[],
  options: { readonly replace?: boolean } = {},
): T3WriteResult[] {
  const replace = options.replace === true;
  const stmts = prepareBaseImportStatements(db);
  return runImportTransaction(db, () => specs.map((spec) => writeSingleThread(db, stmts, spec, replace)));
}
