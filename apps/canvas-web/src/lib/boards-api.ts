import { canvasApiUrl } from "./host-config.ts";
import type { BoardSearchHit, BoardSummary, FolderSummary } from "./wasm/generated-dtos.ts";

export type { BoardSearchHit, BoardSummary, FolderSummary };

export interface SearchResponse {
  query: string;
  results: BoardSearchHit[];
}

export interface CreateBoardInput {
  id?: string;
  title?: string;
  parent_folder_id?: string | null;
  tags?: string[];
}

export interface UpdateBoardInput {
  title?: string;
  parent_folder_id?: string | null;
  tags?: string[];
  archived?: boolean;
}

export interface CreateFolderInput {
  id?: string;
  name: string;
  parent_folder_id?: string | null;
  sort_order?: number;
}

export interface UpdateFolderInput {
  name?: string;
  parent_folder_id?: string | null;
  sort_order?: number;
}

export interface ListBoardsOptions {
  folderId?: string;
  tag?: string;
  includeArchived?: boolean;
}

export interface SearchWorkspaceOptions {
  limit?: number;
  includeArchived?: boolean;
  folderId?: string;
}

export interface DeleteResult {
  ok: true;
  deleted_id: string;
}

/** Typed HTTP error thrown when a workspace or share API request fails. */
export class ApiRequestError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiRequestError";
    this.status = status;
  }
}

type JsonRecord = Record<string, unknown>;

type FieldKind =
  "string" | "string?" | "string|null" | "string|null?" | "number" | "boolean" | "boolean?" | "string[]" | "role";

type DecodeField<K extends FieldKind> = K extends "string"
  ? string
  : K extends "string?"
    ? string | undefined
    : K extends "string|null"
      ? string | null
      : K extends "string|null?"
        ? string | null | undefined
        : K extends "number"
          ? number
          : K extends "boolean"
            ? boolean
            : K extends "boolean?"
              ? boolean | undefined
              : K extends "string[]"
                ? string[]
                : K extends "role"
                  ? "view" | "edit"
                  : never;

export type DecodedObject<S extends Record<string, FieldKind>> = { [K in keyof S]: DecodeField<S[K]> };

export function asRecord(raw: unknown, label: string): JsonRecord {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new ApiRequestError(500, `Invalid ${label} payload`);
  }
  return raw as JsonRecord;
}

function decodeField(val: unknown, kind: FieldKind, path: string): unknown {
  const fail = (): never => {
    throw new ApiRequestError(500, `Invalid ${path}`);
  };
  switch (kind) {
    case "string":
      return typeof val === "string" ? val : fail();
    case "string?":
      return val === undefined ? undefined : typeof val === "string" ? val : fail();
    case "string|null":
      return val === null || val === undefined ? null : typeof val === "string" ? val : fail();
    case "string|null?":
      return val === null || val === undefined ? val : typeof val === "string" ? val : fail();
    case "number":
      return typeof val === "number" && Number.isFinite(val) ? val : fail();
    case "boolean":
      return typeof val === "boolean" ? val : fail();
    case "boolean?":
      return val === undefined ? undefined : typeof val === "boolean" ? val : fail();
    case "string[]":
      return Array.isArray(val) && val.every((item) => typeof item === "string") ? val : fail();
    case "role":
      return val === "view" || val === "edit" ? val : fail();
  }
}

/** Validate an untrusted JSON object against a typed field specification. */
export function decodeObject<S extends Record<string, FieldKind>>(
  raw: unknown,
  label: string,
  spec: S,
): DecodedObject<S> {
  const rec = asRecord(raw, label);
  const out: Record<string, unknown> = {};
  for (const [key, kind] of Object.entries(spec)) {
    out[key] = decodeField(rec[key], kind, `${label}.${key}`);
  }
  return out as DecodedObject<S>;
}

export function parseArray<T>(raw: unknown, label: string, parseItem: (item: unknown) => T): T[] {
  if (!Array.isArray(raw)) throw new ApiRequestError(500, `Invalid ${label} array`);
  return raw.map(parseItem);
}

const BOARD_SPEC = {
  id: "string",
  title: "string",
  parent_folder_id: "string|null",
  tags: "string[]",
  archived: "boolean",
  server_seq: "number",
  node_count: "number",
  created_at_ms: "number",
  updated_at_ms: "number",
} as const;

const FOLDER_SPEC = {
  id: "string",
  name: "string",
  parent_folder_id: "string|null",
  sort_order: "number",
  board_count: "number",
  created_at_ms: "number",
  updated_at_ms: "number",
} as const;

const SEARCH_HIT_SPEC = {
  board_id: "string",
  board_title: "string",
  parent_folder_id: "string|null",
  tags: "string[]",
  archived: "boolean",
  snippet: "string",
  rank: "number",
} as const;

/** Validate an untrusted JSON value as a `BoardSummary`. */
export const parseBoardSummary = (raw: unknown): BoardSummary => decodeObject(raw, "board", BOARD_SPEC);

/** Validate an untrusted JSON value as a `FolderSummary`. */
export const parseFolderSummary = (raw: unknown): FolderSummary => decodeObject(raw, "folder", FOLDER_SPEC);

/** Validate an untrusted JSON value as a `BoardSearchHit`. */
export const parseBoardSearchHit = (raw: unknown): BoardSearchHit => decodeObject(raw, "search_hit", SEARCH_HIT_SPEC);

function parseDeleteResult(raw: unknown): DeleteResult {
  const rec = asRecord(raw, "delete_result");
  if (rec.ok !== true) throw new ApiRequestError(500, "Invalid delete_result.ok");
  return { ok: true, deleted_id: decodeField(rec.deleted_id, "string", "delete_result.deleted_id") as string };
}

async function readErrorMessage(res: Response, fallbackPrefix: string): Promise<string> {
  const fallback = `${fallbackPrefix} (${res.status})`;
  try {
    const body: unknown = await res.json();
    if (typeof body === "object" && body !== null && !Array.isArray(body)) {
      const errVal = (body as JsonRecord).error;
      if (typeof errVal === "string" && errVal.trim()) return errVal;
    }
  } catch {
    // Non-JSON error response body.
  }
  return fallback;
}

export async function requestJson(
  url: string,
  init?: RequestInit,
  errorPrefix = "Request failed",
  parseBody = true,
): Promise<unknown> {
  const headers: Record<string, string> = init?.body
    ? { Accept: "application/json", "Content-Type": "application/json" }
    : { Accept: "application/json" };
  const res = await fetch(canvasApiUrl(url), { cache: "no-store", ...init, headers });
  if (!res.ok) {
    throw new ApiRequestError(res.status, await readErrorMessage(res, errorPrefix));
  }
  return parseBody ? ((await res.json()) as unknown) : undefined;
}

/** List boards from the owner workspace index (`GET /api/boards`). */
export async function listBoards(opts?: ListBoardsOptions): Promise<BoardSummary[]> {
  const params = new URLSearchParams();
  if (opts?.folderId !== undefined) params.set("folder_id", opts.folderId);
  if (opts?.tag !== undefined) params.set("tag", opts.tag);
  if (opts?.includeArchived) params.set("include_archived", "true");
  const qs = params.toString();
  const raw = await requestJson(qs ? `/api/boards?${qs}` : "/api/boards");
  return parseArray(asRecord(raw, "list_boards").boards, "boards", parseBoardSummary);
}

/** Fetch a single board summary (`GET /api/boards/:id`). */
export async function getBoard(id: string): Promise<BoardSummary> {
  const raw = await requestJson(`/api/boards/${encodeURIComponent(id)}`);
  return parseBoardSummary(asRecord(raw, "get_board").board);
}

/** Create a new board (`POST /api/boards`). */
export async function createBoard(input: CreateBoardInput): Promise<BoardSummary> {
  const raw = await requestJson("/api/boards", { method: "POST", body: JSON.stringify(input) });
  return parseBoardSummary(asRecord(raw, "create_board").board);
}

/** Patch board metadata (`PATCH /api/boards/:id`), preserving 3-state `parent_folder_id`. */
export async function updateBoard(id: string, patch: UpdateBoardInput): Promise<BoardSummary> {
  const raw = await requestJson(`/api/boards/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
  return parseBoardSummary(asRecord(raw, "update_board").board);
}

/** Delete a board (`DELETE /api/boards/:id`). */
export async function deleteBoard(id: string): Promise<DeleteResult> {
  const raw = await requestJson(`/api/boards/${encodeURIComponent(id)}`, { method: "DELETE" });
  return parseDeleteResult(raw);
}

/** List all folders ordered by `sort_order`, `name`, `folder_id` (`GET /api/folders`). */
export async function listFolders(): Promise<FolderSummary[]> {
  const raw = await requestJson("/api/folders");
  return parseArray(asRecord(raw, "list_folders").folders, "folders", parseFolderSummary);
}

/** Create a folder (`POST /api/folders`). */
export async function createFolder(input: CreateFolderInput): Promise<FolderSummary> {
  const raw = await requestJson("/api/folders", { method: "POST", body: JSON.stringify(input) });
  return parseFolderSummary(asRecord(raw, "create_folder").folder);
}

/** Update a folder (`PATCH /api/folders/:id`). */
export async function updateFolder(id: string, patch: UpdateFolderInput): Promise<FolderSummary> {
  const raw = await requestJson(`/api/folders/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
  return parseFolderSummary(asRecord(raw, "update_folder").folder);
}

/** Delete a folder (`DELETE /api/folders/:id`). */
export async function deleteFolder(id: string): Promise<DeleteResult> {
  const raw = await requestJson(`/api/folders/${encodeURIComponent(id)}`, { method: "DELETE" });
  return parseDeleteResult(raw);
}

/** Search boards and FTS5 semantic content (`GET /api/search?q=...`). */
export async function searchWorkspace(
  q: string,
  opts?: SearchWorkspaceOptions,
  signal?: AbortSignal,
): Promise<SearchResponse> {
  const params = new URLSearchParams({ q });
  if (opts?.limit !== undefined) params.set("limit", String(opts.limit));
  if (opts?.includeArchived) params.set("include_archived", "true");
  if (opts?.folderId !== undefined) params.set("folder_id", opts.folderId);
  const raw = await requestJson(`/api/search?${params.toString()}`, signal ? { signal } : {});
  const rec = asRecord(raw, "search_response");
  return {
    query: decodeField(rec.query, "string", "search_response.query") as string,
    results: parseArray(rec.results, "results", parseBoardSearchHit),
  };
}
