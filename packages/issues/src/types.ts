// Core domain types for the repo-native, append-only issue graph.
// Facts (IssueOp) are stored; everything else (Issue, ready frontier, verify queue,
// upstream-reopened warnings) is derived by projecting the log.

export const ISSUE_ID_PREFIX = "ctx-";
const LEGACY_ISSUE_ID_RE = /^i-([0-9a-f]{6})$/i;

/** Canonicalize legacy `i-<hex6>` issue IDs to `ctx-<hex6>` while preserving custom IDs. */
export function normalizeIssueId(id: string): string {
  const match = LEGACY_ISSUE_ID_RE.exec(id);
  return match?.[1] ? `${ISSUE_ID_PREFIX}${match[1].toLowerCase()}` : id;
}

export const ISSUE_STATUSES = ["later", "open", "in_progress", "verify", "closed", "dismissed"] as const;
export type IssueStatus = (typeof ISSUE_STATUSES)[number];

export const COPY_STATUSES = ["draft", "approved"] as const;
export type CopyStatus = (typeof COPY_STATUSES)[number];

export const ISSUE_LINK_KINDS = ["blockedBy", "parent", "from"] as const;
export type IssueLinkKind = (typeof ISSUE_LINK_KINDS)[number];

/** Content-addressed attachment filename: `<sha256>.<ext>`. */
export const ISSUE_ASSET_NAME = /^[a-f0-9]{64}\.[a-z0-9]{1,8}$/;
export const ISSUE_ASSET_SHA = /^[a-f0-9]{64}$/;
export const ISSUE_ASSET_EXT = /^[a-z0-9]{1,8}$/;

export const VIDEO_ASSET_EXTS: ReadonlySet<string> = new Set(["webm", "mp4", "mov", "m4v", "ogv"]);

export const isVideoAssetExt = (ext: string): boolean => VIDEO_ASSET_EXTS.has(ext.toLowerCase());

const ASSET_MIME_TYPES: Partial<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  heic: "image/heic",
  heif: "image/heif",
  jxl: "image/jxl",
  tiff: "image/tiff",
  svg: "image/svg+xml",
  webm: "video/webm",
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  ogv: "video/ogg",
};

export const assetMimeType = (ext: string): string => ASSET_MIME_TYPES[ext.toLowerCase()] ?? "application/octet-stream";

export interface IssueViewport {
  w: number;
  h: number;
}

/** Optional situated provenance captured from a live UI surface (web, Electron, iPad). */
export interface IssueContext {
  device?: string;
  branch?: string;
  commit?: string;
  url?: string;
  svelteLoc?: string;
  selector?: string;
  copyId?: string;
  text?: string;
  viewport?: IssueViewport;
}

export interface IssueAttachment {
  sha: string;
  ext: string;
  caption?: string;
}

export interface IssueClaim {
  actor: string;
  device: string;
  branch?: string;
  worktree?: string;
  session?: string;
  transcript?: string;
  at: string;
}

export interface IssueNote {
  at: string;
  actor: string;
  text: string;
  commit?: string;
  session?: string;
  transcript?: string;
}

/** A single transition into `verify`, preserving commit & proof provenance across reopen bounces. */
export interface IssueVerification {
  at: string;
  actor: string;
  commit?: string;
  note?: string;
  proof?: string;
  attachments?: IssueAttachment[];
  session?: string;
  transcript?: string;
}

/** Loose link to an agent thread in `@context/agents` (T3 environmentId + threadId). */
export interface IssueThreadRef {
  environmentId: string;
  threadId: string;
  at?: string;
}

interface IssueOpBase {
  opId: string;
  at: string;
  actor: string;
  device: string;
  issueId: string;
  session?: string;
  transcript?: string;
}

export interface CreateIssueOp extends IssueOpBase {
  type: "create";
  title: string;
  body?: string;
  status?: IssueStatus;
  app?: string;
  tags?: string[];
  blockedBy?: string[];
  parent?: string;
  from?: string;
  context?: IssueContext;
  attachments?: IssueAttachment[];
}

export interface UpdateIssueOp extends IssueOpBase {
  type: "update";
  title?: string;
  body?: string;
  status?: IssueStatus;
  app?: string | null;
  addTags?: string[];
  removeTags?: string[];
  context?: IssueContext;
  claim?: { branch?: string; worktree?: string } | null;
  thread?: IssueThreadRef;
  note?: string;
  proof?: string;
  commit?: string;
}

export interface LinkIssueOp extends IssueOpBase {
  type: "link";
  kind: IssueLinkKind;
  targetId: string;
}

export interface UnlinkIssueOp extends IssueOpBase {
  type: "unlink";
  kind: IssueLinkKind;
  targetId: string;
}

export interface AttachIssueOp extends IssueOpBase {
  type: "attach";
  attachment: IssueAttachment;
}

export interface NoteIssueOp extends IssueOpBase {
  type: "note";
  text: string;
  commit?: string;
}

/** Human UI copy approval / text revision stored in the same append-only op log. */
export interface CopyReviewOp {
  opId: string;
  at: string;
  actor: string;
  device: string;
  type: "copy";
  copyId: string;
  status: CopyStatus;
  template?: string;
  variants?: Record<string, string>;
  app?: string;
  branch?: string;
}

export interface CopyDecision {
  copyId: string;
  status: CopyStatus;
  template?: string;
  variants?: Record<string, string>;
  at: string;
  actor: string;
  device: string;
  app?: string;
  branch?: string;
}

export type IssueOp =
  CreateIssueOp | UpdateIssueOp | LinkIssueOp | UnlinkIssueOp | AttachIssueOp | NoteIssueOp | CopyReviewOp;

export interface Issue {
  id: string;
  title: string;
  body?: string;
  status: IssueStatus;
  app?: string;
  tags: string[];
  blockedBy: string[];
  parent?: string;
  from?: string;
  context?: IssueContext;
  attachments: IssueAttachment[];
  notes: IssueNote[];
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  device: string;
  claimedBy?: IssueClaim;
  threads?: IssueThreadRef[];
  verifiedAt?: string;
  verifiedCommit?: string;
  verifications?: IssueVerification[];
  reopenedAt?: string;
  reopenNote?: string;
  closedAt?: string;
}

export interface UpstreamProblem {
  blockerId: string;
  title: string;
  status: IssueStatus;
  reopenNote?: string;
}

export interface AffectedDependents {
  /** Open dependents that automatically dropped out of `ready`. */
  reblocked: Issue[];
  /** Active or awaiting-verification dependents now flagged with an upstream warning. */
  stale: Issue[];
  /** Already-closed dependents surfaced so the user can decide whether to reopen them. */
  closed: Issue[];
}

export const attachmentName = (a: Pick<IssueAttachment, "sha" | "ext">): string => `${a.sha}.${a.ext}`;
