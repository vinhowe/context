import { canvasApiUrl } from "./host-config.ts";

export interface BoardSummary {
  id: string;
  title: string;
  parent_folder_id: string | null;
  tags: string[];
  archived: boolean;
  server_seq: number;
  node_count: number;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface FolderSummary {
  id: string;
  name: string;
  parent_folder_id: string | null;
  sort_order: number;
  board_count: number;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface BoardSearchHit {
  board_id: string;
  board_title: string;
  parent_folder_id: string | null;
  tags: string[];
  archived: boolean;
  snippet: string;
  rank: number;
}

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

/** Typed HTTP error thrown when an owner workspace API request fails. */
export class ApiRequestError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiRequestError";
    this.status = status;
  }
}

type JsonRecord = Record<string, unknown>;

function asRecord(raw: unknown, label: string): JsonRecord {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new ApiRequestError(500, `Invalid ${label} payload`);
  }
  return raw as JsonRecord;
}

function asString(rec: JsonRecord, key: string, label: string): string {
  const val = rec[key];
  if (typeof val !== "string") throw new ApiRequestError(500, `Invalid ${label}.${key}`);
  return val;
}

function asNullableString(rec: JsonRecord, key: string, label: string): string | null {
  const val = rec[key];
  if (val === null || val === undefined) return null;
  if (typeof val !== "string") throw new ApiRequestError(500, `Invalid ${label}.${key}`);
  return val;
}

function asNumber(rec: JsonRecord, key: string, label: string): number {
  const val = rec[key];
  if (typeof val !== "number" || !Number.isFinite(val)) {
    throw new ApiRequestError(500, `Invalid ${label}.${key}`);
  }
  return val;
}

function asBoolean(rec: JsonRecord, key: string, label: string): boolean {
  const val = rec[key];
  if (typeof val !== "boolean") throw new ApiRequestError(500, `Invalid ${label}.${key}`);
  return val;
}

function asStringArray(rec: JsonRecord, key: string, label: string): string[] {
  const val = rec[key];
  if (!Array.isArray(val) || !val.every((item) => typeof item === "string")) {
    throw new ApiRequestError(500, `Invalid ${label}.${key}`);
  }
  return val;
}

/** Validate an untrusted JSON value as a `BoardSummary`. */
export function parseBoardSummary(raw: unknown): BoardSummary {
  const rec = asRecord(raw, "board");
  return {
    id: asString(rec, "id", "board"),
    title: asString(rec, "title", "board"),
    parent_folder_id: asNullableString(rec, "parent_folder_id", "board"),
    tags: asStringArray(rec, "tags", "board"),
    archived: asBoolean(rec, "archived", "board"),
    server_seq: asNumber(rec, "server_seq", "board"),
    node_count: asNumber(rec, "node_count", "board"),
    created_at_ms: asNumber(rec, "created_at_ms", "board"),
    updated_at_ms: asNumber(rec, "updated_at_ms", "board"),
  };
}

/** Validate an untrusted JSON value as a `FolderSummary`. */
export function parseFolderSummary(raw: unknown): FolderSummary {
  const rec = asRecord(raw, "folder");
  return {
    id: asString(rec, "id", "folder"),
    name: asString(rec, "name", "folder"),
    parent_folder_id: asNullableString(rec, "parent_folder_id", "folder"),
    sort_order: asNumber(rec, "sort_order", "folder"),
    board_count: asNumber(rec, "board_count", "folder"),
    created_at_ms: asNumber(rec, "created_at_ms", "folder"),
    updated_at_ms: asNumber(rec, "updated_at_ms", "folder"),
  };
}

/** Validate an untrusted JSON value as a `BoardSearchHit`. */
export function parseBoardSearchHit(raw: unknown): BoardSearchHit {
  const rec = asRecord(raw, "search_hit");
  return {
    board_id: asString(rec, "board_id", "search_hit"),
    board_title: asString(rec, "board_title", "search_hit"),
    parent_folder_id: asNullableString(rec, "parent_folder_id", "search_hit"),
    tags: asStringArray(rec, "tags", "search_hit"),
    archived: asBoolean(rec, "archived", "search_hit"),
    snippet: asString(rec, "snippet", "search_hit"),
    rank: asNumber(rec, "rank", "search_hit"),
  };
}

function parseDeleteResult(raw: unknown): DeleteResult {
  const rec = asRecord(raw, "delete_result");
  if (rec.ok !== true) throw new ApiRequestError(500, "Invalid delete_result.ok");
  return { ok: true, deleted_id: asString(rec, "deleted_id", "delete_result") };
}

function parseArray<T>(raw: unknown, label: string, parseItem: (item: unknown) => T): T[] {
  if (!Array.isArray(raw)) throw new ApiRequestError(500, `Invalid ${label} array`);
  return raw.map(parseItem);
}

async function readErrorMessage(res: Response): Promise<string> {
  const fallback = `Request failed (${res.status})`;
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

async function requestJson(url: string, init?: RequestInit): Promise<unknown> {
  const headers: Record<string, string> = init?.body
    ? { Accept: "application/json", "Content-Type": "application/json" }
    : { Accept: "application/json" };
  const res = await fetch(canvasApiUrl(url), { cache: "no-store", ...init, headers });
  if (!res.ok) {
    throw new ApiRequestError(res.status, await readErrorMessage(res));
  }
  return (await res.json()) as unknown;
}

/** List boards from the owner workspace index (`GET /api/boards`). */
export async function listBoards(opts?: ListBoardsOptions): Promise<BoardSummary[]> {
  const params = new URLSearchParams();
  if (opts?.folderId !== undefined) params.set("folder_id", opts.folderId);
  if (opts?.tag !== undefined) params.set("tag", opts.tag);
  if (opts?.includeArchived) params.set("include_archived", "true");
  const qs = params.toString();
  const raw = await requestJson(qs ? `/api/boards?${qs}` : "/api/boards");
  const rec = asRecord(raw, "list_boards");
  return parseArray(rec.boards, "boards", parseBoardSummary);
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
  const rec = asRecord(raw, "list_folders");
  return parseArray(rec.folders, "folders", parseFolderSummary);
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
  const init: RequestInit = signal ? { signal } : {};
  const raw = await requestJson(`/api/search?${params.toString()}`, init);
  const rec = asRecord(raw, "search_response");
  return {
    query: asString(rec, "query", "search_response"),
    results: parseArray(rec.results, "results", parseBoardSearchHit),
  };
}
