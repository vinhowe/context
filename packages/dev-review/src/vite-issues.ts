// Issue store helpers for @context/dev-review Vite middleware and Electron main.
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
import type { FeedbackIntent } from "./transport.ts";

export { copyDecisionsToCatalog };

const INTENTS = new Set<FeedbackIntent>(["remove", "change", "move", "style", "note"]);

interface CreatePinImageBody {
  base64?: string;
  ext?: string;
  caption?: string;
}

export interface CreatePinBody {
  app?: string | undefined;
  branch?: string | undefined;
  commit?: string | undefined;
  intent?: FeedbackIntent | undefined;
  note?: string | undefined;
  body?: string | undefined;
  status?: "open" | "later" | undefined;
  copyId?: string | null | undefined;
  svelteLoc?: string | null | undefined;
  selector?: string | undefined;
  text?: string | undefined;
  image?: CreatePinImageBody | undefined;
  images?: readonly CreatePinImageBody[] | undefined;
}

export interface PinFallbackMeta {
  branch?: string | null | undefined;
  commit?: string | null | undefined;
}

function storeBase64Images(store: IssueStore, body: CreatePinBody): IssueAttachment[] {
  const raw = body.images && body.images.length > 0 ? body.images : body.image ? [body.image] : [];
  const attachments: IssueAttachment[] = [];
  for (const img of raw) {
    if (!img.base64) continue;
    const bytes = Buffer.from(img.base64, "base64");
    if (bytes.length === 0) continue;
    const ext = img.ext && ISSUE_ASSET_EXT.test(img.ext) ? img.ext : "png";
    const sha = createHash("sha256").update(bytes).digest("hex");
    store.assets.put(`${sha}.${ext}`, bytes);
    attachments.push(img.caption ? { sha, ext, caption: img.caption } : { sha, ext });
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

export interface CreatePinOpOptions {
  readonly attachments?: readonly IssueAttachment[];
  readonly context?: IssueContext | undefined;
  readonly device?: string;
}

export function buildCreatePinOp(id: string, body: CreatePinBody, opts: CreatePinOpOptions = {}): CreateIssueOp {
  const intent: FeedbackIntent = body.intent && INTENTS.has(body.intent) ? body.intent : "note";
  const detail = body.body?.trim();
  const rawNote = body.note?.trim();
  const title = rawNote && rawNote.length > 0 ? rawNote : `${intent} this control`;
  return {
    opId: newOpId(),
    at: new Date().toISOString(),
    actor: defaultActor(),
    device: opts.device ?? defaultDevice(),
    issueId: id,
    type: "create",
    title,
    status: body.status === "later" ? "later" : "open",
    tags: [intent],
    ...(detail ? { body: detail } : {}),
    ...(body.app ? { app: body.app } : {}),
    ...(opts.context ? { context: opts.context } : {}),
    ...(opts.attachments && opts.attachments.length > 0 ? { attachments: [...opts.attachments] } : {}),
  };
}

/** Append a new UI pin / quick issue op to `store` and return the projected `Issue`. */
export function appendPinToStore(store: IssueStore, body: CreatePinBody, fallback?: PinFallbackMeta): Issue | null {
  const id = newIssueId();
  const attachments = storeBase64Images(store, body);
  const op = buildCreatePinOp(id, body, { attachments, context: buildPinContext(body, fallback) });
  store.append([op]);
  return store.project().get(id) ?? null;
}

/** Append a `dismissed` update op for `id` in `store`. */
export function dismissPinInStore(store: IssueStore, id: string, device = defaultDevice()): void {
  store.append([
    {
      opId: newOpId(),
      at: new Date().toISOString(),
      actor: defaultActor(),
      device,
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
  device = defaultDevice(),
): void {
  const op: CopyReviewOp = {
    opId: newOpId(),
    at: new Date().toISOString(),
    actor: defaultActor(),
    device,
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
