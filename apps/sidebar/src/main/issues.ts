// Offline-first issue & copy-review store for Electron main (`photon`):
// keeps a local @context/issues store in `place.data/issues/` and syncs ops + image attachments
// to context-hub's `/issues/*` doorway whenever `hub` is configured and reachable.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  defaultActor,
  ISSUE_ASSET_EXT,
  ISSUE_ASSET_NAME,
  IssueStore,
  newIssueId,
  newOpId,
  type CopyDecision,
  type CopyReviewOp,
  type CreateIssueOp,
  type Issue,
  type IssueAttachment,
  type IssueContext,
} from "@context/issues";
import type {
  ReviewBuildIssue,
  ReviewBuildSummary,
  ReviewCopyEntry,
  ReviewCopyUpdate,
  ReviewIntent,
  ReviewLoadResult,
  ReviewPin,
  ReviewPinCreate,
} from "$shared/ipc";
import { writeAtomic } from "./files.js";

const RETRY_MS = 60_000;
const SYNC_TIMEOUT_MS = 10_000;
const INTENTS = new Set<ReviewIntent>(["remove", "change", "move", "style", "note"]);

const intentOf = (issue: Issue): ReviewIntent =>
  issue.tags.find((t): t is ReviewIntent => INTENTS.has(t as ReviewIntent)) ?? "note";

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

function toPin(issue: Issue): ReviewPin {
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

function toCopyMap(decisions: ReadonlyMap<string, CopyDecision>): Record<string, ReviewCopyEntry> {
  const out: Record<string, ReviewCopyEntry> = {};
  for (const d of decisions.values()) {
    out[d.copyId] = {
      status: d.status,
      ...(d.template !== undefined ? { template: d.template } : {}),
      ...(d.variants ? { variants: { ...d.variants } } : {}),
    };
  }
  return out;
}

function readJson<T>(path: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return fallback;
  }
}

export interface ReviewBuildMeta {
  readonly commit: string | null;
  readonly branch?: string | null;
  readonly dirty?: boolean;
}

function normalizeBuildMeta(raw: string | null | ReviewBuildMeta): ReviewBuildMeta {
  if (typeof raw === "string" || raw === null) return { commit: raw };
  return raw;
}

function parseBuildIssue(raw: unknown): ReviewBuildIssue | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || typeof r.title !== "string" || typeof r.fixSha !== "string") return null;
  const app = typeof r.app === "string" && r.app.length > 0 ? r.app : undefined;
  return { id: r.id, title: r.title, fixSha: r.fixSha, ...(app ? { app } : {}) };
}

function nonEmptyText(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

function parseMissingVerifyCount(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0;
}

function parseBuildSummary(raw: unknown): ReviewBuildSummary | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const sha = nonEmptyText(r.sha);
  if (!sha || !Array.isArray(r.includedVerify)) return null;
  const subject = nonEmptyText(r.subject);
  const onMain = typeof r.onMain === "boolean" ? r.onMain : undefined;
  const includedVerify = r.includedVerify.map(parseBuildIssue).filter((i): i is ReviewBuildIssue => i !== null);
  return {
    sha,
    ...(subject ? { subject } : {}),
    ...(onMain !== undefined ? { onMain } : {}),
    includedVerify,
    missingVerifyCount: parseMissingVerifyCount(r.missingVerifyCount),
  };
}

type ContextTextKey = "branch" | "commit" | "svelteLoc" | "selector" | "copyId" | "text";

function buildContext(input: ReviewPinCreate, fallback: ReviewBuildMeta): IssueContext | undefined {
  const fields: readonly (readonly [ContextTextKey, string | null | undefined])[] = [
    ["branch", input.branch ?? fallback.branch],
    ["commit", input.commit ?? fallback.commit],
    ["svelteLoc", input.svelteLoc],
    ["selector", input.selector],
    ["copyId", input.copyId],
    ["text", input.text],
  ];
  const ctx: IssueContext = {};
  for (const [key, val] of fields) {
    if (val) ctx[key] = val;
  }
  return Object.keys(ctx).length ? ctx : undefined;
}

export class ReviewSync {
  private readonly store: IssueStore;
  private readonly buildMeta: ReviewBuildMeta;
  private readonly unsentFile: string;
  private readonly cursorFile: string;
  private unsentAssets: string[];
  private cursor: number;
  private syncing = false;

  constructor(
    dir: string,
    private readonly hub: string | null,
    private readonly device: string,
    buildMeta: string | null | ReviewBuildMeta = null,
  ) {
    this.buildMeta = normalizeBuildMeta(buildMeta);
    this.store = new IssueStore(dir);
    this.unsentFile = join(dir, "unsent-assets.json");
    this.cursorFile = join(dir, "sync-cursor.json");
    this.unsentAssets = readJson<string[]>(this.unsentFile, []).filter((n) => ISSUE_ASSET_NAME.test(n));
    this.cursor = readJson<number>(this.cursorFile, 0);
    if (hub) {
      setInterval(() => void this.sync(), RETRY_MS).unref();
      void this.sync();
    }
  }

  async load(): Promise<ReviewLoadResult> {
    if (this.hub) await this.sync();
    return {
      pins: [...this.store.project().values()].map(toPin),
      copy: toCopyMap(this.store.projectCopy()),
      ...(this.buildMeta.branch ? { branch: this.buildMeta.branch } : {}),
      ...(this.buildMeta.commit ? { commit: this.buildMeta.commit } : {}),
      ...(this.buildMeta.dirty ? { dirty: true } : {}),
      label: this.hub ? `${this.hub}/issues` : this.store.opsPath,
    };
  }

  async fetchBuildInfo(sha: string, app?: string): Promise<ReviewBuildSummary | null> {
    if (!this.hub || !sha) return null;
    try {
      const params = new URLSearchParams({ sha });
      if (app) params.set("app", app);
      const res = await fetch(`${this.hub}/issues/build-info?${params.toString()}`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return null;
      return parseBuildSummary((await res.json()) as unknown);
    } catch {
      return null;
    }
  }

  private storeImage(image: ReviewPinCreate["image"]): IssueAttachment | null {
    if (!image?.bytes.byteLength) return null;
    const bytes = Buffer.from(image.bytes);
    const ext = ISSUE_ASSET_EXT.test(image.ext) ? image.ext : "png";
    const sha = createHash("sha256").update(bytes).digest("hex");
    const name = `${sha}.${ext}`;
    this.store.assets.put(name, bytes);
    if (this.hub && !this.unsentAssets.includes(name)) {
      this.unsentAssets.push(name);
      writeAtomic(this.unsentFile, JSON.stringify(this.unsentAssets));
    }
    return image.caption ? { sha, ext, caption: image.caption } : { sha, ext };
  }

  private storeImages(input: ReviewPinCreate): IssueAttachment[] {
    const raw = input.images && input.images.length > 0 ? input.images : input.image ? [input.image] : [];
    const attachments: IssueAttachment[] = [];
    for (const img of raw) {
      const att = this.storeImage(img);
      if (att) attachments.push(att);
    }
    return attachments;
  }

  createPin(input: ReviewPinCreate): ReviewPin | null {
    const id = newIssueId();
    const intent = INTENTS.has(input.intent) ? input.intent : "note";
    const title = input.note.trim() || `${intent} this control`;
    const detail = input.body?.trim();
    const attachments = this.storeImages(input);
    const context = buildContext(input, this.buildMeta);
    const op: CreateIssueOp = {
      opId: newOpId(),
      at: new Date().toISOString(),
      actor: defaultActor(),
      device: this.device,
      issueId: id,
      type: "create",
      title,
      ...(detail ? { body: detail } : {}),
      status: input.status === "later" ? "later" : "open",
      ...(input.app ? { app: input.app } : {}),
      tags: [intent],
      ...(context ? { context } : {}),
      ...(attachments.length > 0 ? { attachments } : {}),
    };
    this.store.append([op]);
    void this.sync();
    const created = this.store.project().get(id);
    return created ? toPin(created) : null;
  }

  dismissPin(id: string): boolean {
    if (!id) return false;
    this.store.append([
      {
        opId: newOpId(),
        at: new Date().toISOString(),
        actor: defaultActor(),
        device: this.device,
        issueId: id,
        type: "update",
        status: "dismissed",
      },
    ]);
    void this.sync();
    return true;
  }

  saveCopy(update: ReviewCopyUpdate): ReviewCopyEntry | null {
    if (!update.id) return null;
    const op: CopyReviewOp = {
      opId: newOpId(),
      at: new Date().toISOString(),
      actor: defaultActor(),
      device: this.device,
      type: "copy",
      copyId: update.id,
      status: update.status,
      ...(update.template !== undefined ? { template: update.template } : {}),
      ...(update.variants ? { variants: update.variants } : {}),
      ...(update.app ? { app: update.app } : {}),
    };
    this.store.append([op]);
    void this.sync();
    return {
      status: update.status,
      ...(update.template !== undefined ? { template: update.template } : {}),
      ...(update.variants ? { variants: update.variants } : {}),
    };
  }

  private async uploadAsset(name: string): Promise<boolean> {
    if (!this.hub) return false;
    const path = this.store.assets.path(name);
    if (!existsSync(path)) return true;
    const url = `${this.hub}/issues/assets/${name}`;
    if ((await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(SYNC_TIMEOUT_MS) })).ok) return true;
    return (await fetch(url, { method: "PUT", body: readFileSync(path), signal: AbortSignal.timeout(SYNC_TIMEOUT_MS) }))
      .ok;
  }

  private async flushAssets(): Promise<void> {
    if (!this.unsentAssets.length) return;
    const batch = [...this.unsentAssets];
    const results = await Promise.all(batch.map((n) => this.uploadAsset(n).catch(() => false)));
    const uploaded = new Set(batch.filter((_, i) => results[i]));
    if (uploaded.size === 0) return;
    this.unsentAssets = this.unsentAssets.filter((n) => !uploaded.has(n));
    writeAtomic(this.unsentFile, JSON.stringify(this.unsentAssets));
  }

  private async sync(): Promise<void> {
    if (!this.hub || this.syncing) return;
    this.syncing = true;
    try {
      await this.flushAssets();
      const localOps = this.store.readOps();
      if (localOps.length) {
        await fetch(`${this.hub}/issues/ops`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ops: localOps }),
          signal: AbortSignal.timeout(SYNC_TIMEOUT_MS),
        });
      }
      const res = await fetch(`${this.hub}/issues/ops?after=${String(this.cursor)}`, {
        signal: AbortSignal.timeout(SYNC_TIMEOUT_MS),
      });
      if (!res.ok) return;
      const data = (await res.json()) as { ops?: unknown[]; cursor?: number };
      if (Array.isArray(data.ops) && data.ops.length) this.store.append(data.ops);
      if (typeof data.cursor === "number" && data.cursor > this.cursor) {
        this.cursor = data.cursor;
        writeAtomic(this.cursorFile, JSON.stringify(this.cursor));
      }
    } catch {
      // Offline on photon is normal; retry timer picks up once neutron is back.
    } finally {
      this.syncing = false;
    }
  }
}
