// Offline-first issue & copy-review store for Electron main (`photon`):
// keeps a local @context/issues store in `place.data/issues/` and syncs ops + image attachments
// to context-hub's `/issues/*` doorway whenever `hub` is configured and reachable.
import { join } from "node:path";
import { buildCreatePinOp, buildPinContext, copyDecisionsToCatalog, issueToPin } from "@context/dev-review/issues";
import {
  defaultActor,
  ISSUE_ASSET_EXT,
  ISSUE_ASSET_NAME,
  IssueStore,
  newIssueId,
  newOpId,
  type CopyReviewOp,
  type IssueAttachment,
} from "@context/issues";
import { fetchBuildInfo, issueAssetUrl } from "@context/issues/client";
import type {
  ReviewBuildSummary,
  ReviewCopyEntry,
  ReviewCopyUpdate,
  ReviewLoadResult,
  ReviewPin,
  ReviewPinCreate,
} from "$shared/ipc";
import { AssetUploadQueue, sha256 } from "./asset-queue.js";
import { readJson, writeJson } from "./files.js";

const RETRY_MS = 60_000;
const SYNC_TIMEOUT_MS = 10_000;

export interface ReviewBuildMeta {
  readonly commit: string | null;
  readonly branch?: string | null;
  readonly dirty?: boolean;
}

function normalizeBuildMeta(raw: string | null | ReviewBuildMeta): ReviewBuildMeta {
  return typeof raw === "string" || raw === null ? { commit: raw } : raw;
}

export class ReviewSync {
  private readonly store: IssueStore;
  private readonly buildMeta: ReviewBuildMeta;
  private readonly queue: AssetUploadQueue | null;
  private readonly cursorFile: string;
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
    this.cursorFile = join(dir, "sync-cursor.json");
    this.cursor = readJson(this.cursorFile, 0, (raw) => (typeof raw === "number" ? raw : 0));
    this.queue = hub
      ? new AssetUploadQueue(join(dir, "unsent-assets.json"), ISSUE_ASSET_NAME, {
          pathOf: (n) => this.store.assets.path(n),
          urlOf: (n) => issueAssetUrl(hub, n),
          timeoutMs: SYNC_TIMEOUT_MS,
        })
      : null;
    if (hub) {
      setInterval(() => void this.sync(), RETRY_MS).unref();
      void this.sync();
    }
  }

  async load(): Promise<ReviewLoadResult> {
    if (this.hub) await this.sync();
    return {
      pins: [...this.store.project().values()].map(issueToPin),
      copy: copyDecisionsToCatalog(this.store.projectCopy()),
      ...(this.buildMeta.branch ? { branch: this.buildMeta.branch } : {}),
      ...(this.buildMeta.commit ? { commit: this.buildMeta.commit } : {}),
      ...(this.buildMeta.dirty ? { dirty: true } : {}),
      label: this.hub ? `${this.hub}/issues` : this.store.opsPath,
    };
  }

  async fetchBuildInfo(sha: string, app?: string): Promise<ReviewBuildSummary | null> {
    if (!this.hub || !sha) return null;
    return fetchBuildInfo(this.hub, sha, { app, signal: AbortSignal.timeout(5000) });
  }

  private storeImage(image: ReviewPinCreate["image"]): IssueAttachment | null {
    if (!image?.bytes.byteLength) return null;
    const bytes = Buffer.from(image.bytes);
    const ext = ISSUE_ASSET_EXT.test(image.ext) ? image.ext : "png";
    const sha = sha256(bytes);
    const name = `${sha}.${ext}`;
    this.store.assets.put(name, bytes);
    this.queue?.enqueue(name);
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
    const attachments = this.storeImages(input);
    const context = buildPinContext(input, this.buildMeta);
    const { image: _img, images: _imgs, ...pinBody } = input;
    const op = buildCreatePinOp(id, pinBody, { attachments, context, device: this.device });
    this.store.append([op]);
    void this.sync();
    const created = this.store.project().get(id);
    return created ? issueToPin(created) : null;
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

  private async sync(): Promise<void> {
    if (!this.hub || !this.queue || this.syncing) return;
    this.syncing = true;
    try {
      await this.queue.flush();
      const localOps = this.store.readOps();
      if (localOps.length) {
        await fetch(`${this.hub}/issues/ops`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ops: localOps }),
          signal: AbortSignal.timeout(SYNC_TIMEOUT_MS),
        });
      }
      await this.pullRemoteOps(this.hub);
    } catch {
      // Offline on photon is normal; retry timer picks up once neutron is back.
    } finally {
      this.syncing = false;
    }
  }

  private async pullRemoteOps(hub: string): Promise<void> {
    const res = await fetch(`${hub}/issues/ops?after=${String(this.cursor)}`, {
      signal: AbortSignal.timeout(SYNC_TIMEOUT_MS),
    });
    if (!res.ok) return;
    const data = (await res.json()) as { ops?: unknown[]; cursor?: number };
    if (Array.isArray(data.ops) && data.ops.length) this.store.append(data.ops);
    if (typeof data.cursor === "number" && data.cursor > this.cursor) {
      this.cursor = data.cursor;
      writeJson(this.cursorFile, this.cursor);
    }
  }
}
