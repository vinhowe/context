// Adapter translating @context/issues records <-> @context/dev-review FeedbackPin & CopyEntry shapes.
import { createHash } from "node:crypto";
import {
  defaultActor,
  defaultDevice,
  ISSUE_ASSET_EXT,
  newIssueId,
  newOpId,
  type CopyReviewOp,
  type CreateIssueOp,
  type Issue,
  type IssueAttachment,
  type IssueContext,
  type IssueStore,
} from "@context/issues";
import { copyDecisionsToCatalog } from "@context/issues/core";
import type { FeedbackIntent, FeedbackPin } from "./transport.ts";

export { copyDecisionsToCatalog };

const INTENTS = new Set<FeedbackIntent>(["remove", "change", "move", "style", "note"]);

function intentOf(issue: Issue): FeedbackIntent {
  const found = issue.tags.find((t): t is FeedbackIntent => INTENTS.has(t as FeedbackIntent));
  return found ?? "note";
}

function pinContextFields(ctx: IssueContext | undefined) {
  const c = ctx ?? {};
  return {
    ...(c.branch ? { branch: c.branch } : {}),
    ...(c.commit ? { commit: c.commit } : {}),
    copyId: c.copyId ?? null,
    svelteLoc: c.svelteLoc ?? null,
    selector: c.selector ?? "",
    text: c.text ?? "",
  };
}

/** Project an @context/issues Issue into the compact FeedbackPin shown in DevOverlay. */
export function issueToPin(issue: Issue): FeedbackPin {
  return {
    id: issue.id,
    createdAt: issue.createdAt,
    status: issue.status,
    ...(issue.app ? { app: issue.app } : {}),
    intent: intentOf(issue),
    note: issue.title,
    ...pinContextFields(issue.context),
    ...(issue.attachments.length ? { attachmentCount: issue.attachments.length } : {}),
  };
}

interface CreatePinImageBody {
  base64?: string;
  ext?: string;
  caption?: string;
}

export interface CreatePinBody {
  app?: string;
  branch?: string;
  commit?: string;
  intent?: FeedbackIntent;
  note?: string;
  body?: string;
  status?: "open" | "later";
  copyId?: string | null;
  svelteLoc?: string | null;
  selector?: string;
  text?: string;
  image?: CreatePinImageBody;
  images?: readonly CreatePinImageBody[];
}

export interface PinFallbackMeta {
  branch?: string | null | undefined;
  commit?: string | null | undefined;
}

function storeBase64Image(store: IssueStore, img: CreatePinImageBody | undefined): IssueAttachment | null {
  if (!img?.base64) return null;
  const bytes = Buffer.from(img.base64, "base64");
  if (bytes.length === 0) return null;
  const ext = img.ext && ISSUE_ASSET_EXT.test(img.ext) ? img.ext : "png";
  const sha = createHash("sha256").update(bytes).digest("hex");
  store.assets.put(`${sha}.${ext}`, bytes);
  return img.caption ? { sha, ext, caption: img.caption } : { sha, ext };
}

function storeBase64Images(store: IssueStore, body: CreatePinBody): IssueAttachment[] {
  const raw: readonly CreatePinImageBody[] =
    body.images && body.images.length > 0 ? body.images : body.image ? [body.image] : [];
  const attachments: IssueAttachment[] = [];
  for (const img of raw) {
    const att = storeBase64Image(store, img);
    if (att) attachments.push(att);
  }
  return attachments;
}

type ContextTextKey = "branch" | "commit" | "svelteLoc" | "selector" | "copyId" | "text";

export function buildPinContext(
  body: Pick<CreatePinBody, ContextTextKey>,
  fallback?: PinFallbackMeta,
): IssueContext | undefined {
  const fields: readonly (readonly [ContextTextKey, string | null | undefined])[] = [
    ["branch", body.branch ?? fallback?.branch],
    ["commit", body.commit ?? fallback?.commit],
    ["svelteLoc", body.svelteLoc],
    ["selector", body.selector],
    ["copyId", body.copyId],
    ["text", body.text],
  ];
  const ctx: IssueContext = {};
  for (const [k, v] of fields) {
    if (v) ctx[k] = v;
  }
  return Object.keys(ctx).length ? ctx : undefined;
}

function nonEmptyTrimmed(value: string | undefined): string | undefined {
  const s = value?.trim();
  return s && s.length > 0 ? s : undefined;
}

export interface CreatePinOpOptions {
  readonly attachments?: readonly IssueAttachment[];
  readonly context?: IssueContext | undefined;
  readonly device?: string;
}

function normalizePinIntent(intent: FeedbackIntent | undefined): FeedbackIntent {
  return intent && INTENTS.has(intent) ? intent : "note";
}

function applyPinOpOptionals(op: CreateIssueOp, body: CreatePinBody, opts: CreatePinOpOptions): void {
  const detail = nonEmptyTrimmed(body.body);
  if (detail) op.body = detail;
  if (body.app) op.app = body.app;
  if (opts.context) op.context = opts.context;
  if (opts.attachments && opts.attachments.length > 0) op.attachments = [...opts.attachments];
}

export function buildCreatePinOp(id: string, body: CreatePinBody, opts: CreatePinOpOptions = {}): CreateIssueOp {
  const intent = normalizePinIntent(body.intent);
  const op: CreateIssueOp = {
    opId: newOpId(),
    at: new Date().toISOString(),
    actor: defaultActor(),
    device: opts.device ?? defaultDevice(),
    issueId: id,
    type: "create",
    title: nonEmptyTrimmed(body.note) ?? `${intent} this control`,
    status: body.status === "later" ? "later" : "open",
    tags: [intent],
  };
  applyPinOpOptionals(op, body, opts);
  return op;
}

/** Append a new UI pin / quick issue op to `store` and return its FeedbackPin projection. */
export function appendPinToStore(store: IssueStore, body: CreatePinBody, fallback?: PinFallbackMeta): FeedbackPin {
  const id = newIssueId();
  const attachments = storeBase64Images(store, body);
  const op = buildCreatePinOp(id, body, { attachments, context: buildPinContext(body, fallback) });
  store.append([op]);
  const created = store.project().get(id);
  if (created) return issueToPin(created);
  return {
    id,
    createdAt: op.at,
    status: op.status ?? "open",
    intent: intentOf({ tags: op.tags ?? [] } as Issue),
    note: op.title,
    ...pinContextFields(op.context),
    ...(attachments.length > 0 ? { attachmentCount: attachments.length } : {}),
  };
}

/** Append a `dismissed` update op for `id` in `store`. */
export function dismissPinInStore(store: IssueStore, id: string): void {
  store.append([
    {
      opId: newOpId(),
      at: new Date().toISOString(),
      actor: defaultActor(),
      device: defaultDevice(),
      issueId: id,
      type: "update",
      status: "dismissed",
    },
  ]);
}

/** Append a human copy approval / edit op to `store`. */
export function appendCopyToStore(
  store: IssueStore,
  payload: {
    id: string;
    status: "draft" | "approved";
    template?: string;
    variants?: Record<string, string>;
    app?: string;
    branch?: string;
  },
): void {
  const op: CopyReviewOp = {
    opId: newOpId(),
    at: new Date().toISOString(),
    actor: defaultActor(),
    device: defaultDevice(),
    type: "copy",
    copyId: payload.id,
    status: payload.status,
    ...(payload.template !== undefined ? { template: payload.template } : {}),
    ...(payload.variants !== undefined ? { variants: payload.variants } : {}),
    ...(payload.app ? { app: payload.app } : {}),
    ...(payload.branch ? { branch: payload.branch } : {}),
  };
  store.append([op]);
}
