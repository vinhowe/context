// Runtime validation and canonical op builders for IssueOp values.
import { newIssueId, newOpId } from "./ids.ts";
import {
  COPY_STATUSES,
  ISSUE_ASSET_EXT,
  ISSUE_ASSET_SHA,
  ISSUE_LINK_KINDS,
  ISSUE_STATUSES,
  normalizeIssueId,
  type AttachIssueOp,
  type CopyReviewOp,
  type CopyStatus,
  type CreateIssueOp,
  type IssueAttachment,
  type IssueContext,
  type IssueLinkKind,
  type IssueOp,
  type IssueStatus,
  type IssueThreadRef,
  type IssueViewport,
  type LinkIssueOp,
  type NoteIssueOp,
  type UnlinkIssueOp,
  type UpdateIssueOp,
} from "./types.ts";

const STATUS_SET = new Set<string>(ISSUE_STATUSES);
const COPY_STATUS_SET = new Set<string>(COPY_STATUSES);
const LINK_SET = new Set<string>(ISSUE_LINK_KINDS);
const MAX_ID = 64;

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
export const nonEmptyStr = (v: unknown, max = 4096): string | undefined =>
  typeof v === "string" && v.length > 0 && v.length <= max ? v : undefined;
const optStr = (v: unknown, max = 16384): string | undefined =>
  typeof v === "string" && v.length <= max ? v : undefined;
const optStatus = (v: unknown): IssueStatus | undefined =>
  typeof v === "string" && STATUS_SET.has(v) ? (v as IssueStatus) : undefined;
const optLinkKind = (v: unknown): IssueLinkKind | undefined =>
  typeof v === "string" && LINK_SET.has(v) ? (v as IssueLinkKind) : undefined;

function optStringList(v: unknown, maxLen = 64): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: string[] = [];
  for (const item of v) {
    const s = nonEmptyStr(item, maxLen);
    if (!s) return undefined;
    out.push(s);
  }
  return out;
}

function parseViewport(v: unknown): IssueViewport | undefined {
  if (!isRecord(v)) return undefined;
  if (typeof v.w !== "number" || typeof v.h !== "number") return undefined;
  if (!Number.isFinite(v.w) || !Number.isFinite(v.h) || v.w <= 0 || v.h <= 0) return undefined;
  return { w: Math.round(v.w), h: Math.round(v.h) };
}

function parseContext(v: unknown): IssueContext | undefined {
  if (!isRecord(v)) return undefined;
  const out: IssueContext = {};
  const keys = ["device", "branch", "commit", "url", "svelteLoc", "selector", "copyId", "text"] as const;
  for (const k of keys) {
    const val = nonEmptyStr(v[k], 512);
    if (val !== undefined) out[k] = val;
  }
  const vp = parseViewport(v.viewport);
  if (vp) out.viewport = vp;
  return Object.keys(out).length > 0 ? out : undefined;
}

function parseAttachment(v: unknown): IssueAttachment | null {
  if (!isRecord(v)) return null;
  const sha = typeof v.sha === "string" && ISSUE_ASSET_SHA.test(v.sha) ? v.sha : null;
  const ext = typeof v.ext === "string" && ISSUE_ASSET_EXT.test(v.ext) ? v.ext : null;
  if (!sha || !ext) return null;
  const caption = nonEmptyStr(v.caption, 512);
  return caption ? { sha, ext, caption } : { sha, ext };
}

function parseAttachmentList(v: unknown): IssueAttachment[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: IssueAttachment[] = [];
  for (const item of v) {
    const parsed = parseAttachment(item);
    if (!parsed) return undefined;
    out.push(parsed);
  }
  return out;
}

function parseBase(r: Record<string, unknown>) {
  const opId = nonEmptyStr(r.opId, MAX_ID);
  const at = nonEmptyStr(r.at, 64);
  const actor = nonEmptyStr(r.actor, 64);
  const device = nonEmptyStr(r.device, 64);
  const rawIssueId = nonEmptyStr(r.issueId, MAX_ID);
  if (!opId || !at || !actor || !device || !rawIssueId) return null;
  const issueId = normalizeIssueId(rawIssueId);
  const session = nonEmptyStr(r.session, 128);
  const transcript = nonEmptyStr(r.transcript, 1024);
  return { opId, at, actor, device, issueId, ...(session ? { session } : {}), ...(transcript ? { transcript } : {}) };
}

type DefinedProps<T extends Record<string, unknown>> = { [K in keyof T]?: Exclude<T[K], undefined> };

export function compact<T extends Record<string, unknown>>(obj: T): DefinedProps<T> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) if (v !== undefined) out[k] = v;
  return out as DefinedProps<T>;
}

export interface CreateIssueOpInput {
  readonly opId?: string | undefined;
  readonly at?: string | undefined;
  readonly actor: string;
  readonly device: string;
  readonly issueId?: string | undefined;
  readonly session?: string | undefined;
  readonly transcript?: string | undefined;
  readonly title: string;
  readonly body?: string | undefined;
  readonly status?: IssueStatus | undefined;
  readonly app?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly blockedBy?: readonly string[] | undefined;
  readonly parent?: string | undefined;
  readonly from?: string | undefined;
  readonly context?: IssueContext | undefined;
  readonly attachments?: readonly IssueAttachment[] | undefined;
}

const optList = <T>(v: readonly T[] | undefined): T[] | undefined => (v && v.length > 0 ? [...v] : undefined);

/** Build a canonical `create` IssueOp with default opId/at/issueId and empty optional fields omitted. */
export function buildCreateIssueOp(input: CreateIssueOpInput): CreateIssueOp {
  return {
    opId: input.opId ?? newOpId(),
    at: input.at ?? new Date().toISOString(),
    actor: input.actor,
    device: input.device,
    issueId: input.issueId ?? newIssueId(),
    type: "create",
    title: input.title,
    ...compact({
      session: nonEmptyStr(input.session),
      transcript: nonEmptyStr(input.transcript),
      body: nonEmptyStr(input.body, 16384),
      status: input.status,
      app: nonEmptyStr(input.app),
      tags: optList(input.tags),
      blockedBy: optList(input.blockedBy),
      parent: nonEmptyStr(input.parent),
      from: nonEmptyStr(input.from),
      context: input.context && Object.keys(input.context).length > 0 ? input.context : undefined,
      attachments: optList(input.attachments),
    }),
  };
}

function optIssueId(v: unknown): string | undefined {
  const s = nonEmptyStr(v, MAX_ID);
  return s ? normalizeIssueId(s) : undefined;
}

function parseCreate(
  base: NonNullable<ReturnType<typeof parseBase>>,
  r: Record<string, unknown>,
): CreateIssueOp | null {
  const title = nonEmptyStr(r.title, 512);
  if (!title) return null;
  const status = optStatus(r.status);
  if (r.status !== undefined && !status) return null;
  const extras = compact({
    body: optStr(r.body),
    status,
    app: nonEmptyStr(r.app, 64),
    tags: optStringList(r.tags),
    blockedBy: optStringList(r.blockedBy)?.map(normalizeIssueId),
    parent: optIssueId(r.parent),
    from: optIssueId(r.from),
    context: parseContext(r.context),
    attachments: parseAttachmentList(r.attachments),
  });
  return { ...base, type: "create", title, ...extras };
}

function parseClaimPatch(v: unknown): { branch?: string; worktree?: string } | null | undefined {
  if (v === undefined || v === null) return v;
  if (!isRecord(v)) return undefined;
  return compact({ branch: nonEmptyStr(v.branch, 128), worktree: nonEmptyStr(v.worktree, 256) });
}

function parseThreadRef(v: unknown): IssueThreadRef | undefined {
  if (!isRecord(v)) return undefined;
  const environmentId = nonEmptyStr(v.environmentId, 128);
  const threadId = nonEmptyStr(v.threadId, 128);
  if (!environmentId || !threadId) return undefined;
  const at = nonEmptyStr(v.at, 64);
  return at ? { environmentId, threadId, at } : { environmentId, threadId };
}

function parseUpdate(
  base: NonNullable<ReturnType<typeof parseBase>>,
  r: Record<string, unknown>,
): UpdateIssueOp | null {
  const status = optStatus(r.status);
  if (r.status !== undefined && !status) return null;
  const extras = compact({
    title: nonEmptyStr(r.title, 512),
    body: optStr(r.body),
    status,
    app: r.app === null ? null : nonEmptyStr(r.app, 64),
    addTags: optStringList(r.addTags),
    removeTags: optStringList(r.removeTags),
    context: parseContext(r.context),
    claim: parseClaimPatch(r.claim),
    thread: parseThreadRef(r.thread),
    note: nonEmptyStr(r.note, 4096),
    proof: nonEmptyStr(r.proof, 4096),
    commit: nonEmptyStr(r.commit, 64),
  });
  return { ...base, type: "update", ...extras };
}

function parseLink(
  base: NonNullable<ReturnType<typeof parseBase>>,
  r: Record<string, unknown>,
  type: "link" | "unlink",
): LinkIssueOp | UnlinkIssueOp | null {
  const kind = optLinkKind(r.kind);
  const rawTargetId = nonEmptyStr(r.targetId, MAX_ID);
  if (!kind || !rawTargetId) return null;
  return { ...base, type, kind, targetId: normalizeIssueId(rawTargetId) };
}

function parseAttach(
  base: NonNullable<ReturnType<typeof parseBase>>,
  r: Record<string, unknown>,
): AttachIssueOp | null {
  const attachment = parseAttachment(r.attachment);
  return attachment ? { ...base, type: "attach", attachment } : null;
}

function parseNote(base: NonNullable<ReturnType<typeof parseBase>>, r: Record<string, unknown>): NoteIssueOp | null {
  const text = nonEmptyStr(r.text, 8192);
  if (!text) return null;
  const commit = nonEmptyStr(r.commit, 64);
  return { ...base, type: "note", text, ...(commit ? { commit } : {}) };
}

function parseStringMap(v: unknown): Record<string, string> | undefined {
  if (!isRecord(v)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v)) {
    if (!k || k.length > 64 || typeof val !== "string" || val.length > 4096) return undefined;
    out[k] = val;
  }
  return out;
}

function parseCopy(r: Record<string, unknown>): CopyReviewOp | null {
  const opId = nonEmptyStr(r.opId, MAX_ID);
  const at = nonEmptyStr(r.at, 64);
  const actor = nonEmptyStr(r.actor, 64);
  const device = nonEmptyStr(r.device, 64);
  const copyId = nonEmptyStr(r.copyId, 128);
  const status = typeof r.status === "string" && COPY_STATUS_SET.has(r.status) ? (r.status as CopyStatus) : null;
  if (!opId || !at || !actor || !device || !copyId || !status) return null;
  const extras = compact({
    template: optStr(r.template, 4096),
    variants: parseStringMap(r.variants),
    app: nonEmptyStr(r.app, 64),
    branch: nonEmptyStr(r.branch, 128),
  });
  return { opId, at, actor, device, type: "copy", copyId, status, ...extras };
}

/** Validate an untrusted value as an IssueOp; returns null if malformed. */
export function parseIssueOp(raw: unknown): IssueOp | null {
  if (!isRecord(raw)) return null;
  if (raw.type === "copy") return parseCopy(raw);
  const base = parseBase(raw);
  if (!base) return null;
  switch (raw.type) {
    case "create":
      return parseCreate(base, raw);
    case "update":
      return parseUpdate(base, raw);
    case "link":
      return parseLink(base, raw, "link");
    case "unlink":
      return parseLink(base, raw, "unlink");
    case "attach":
      return parseAttach(base, raw);
    case "note":
      return parseNote(base, raw);
    default:
      return null;
  }
}
