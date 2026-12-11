/**
 * Normalization, validation, send-readiness, and reactive upload controller for composer attachments.
 */
import {
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  getProviderAttachmentLimitError,
  isProviderSendTurnSupportedImageMimeType,
  type ChatAttachment,
} from "@t3tools/contracts";
import { SvelteMap } from "svelte/reactivity";

import { deleteAttachmentUpload, uploadAttachment, type EnvironmentId } from "./t3";

type ComposerAttachmentKind = "image" | "file";
type ComposerAttachmentStatus = "uploading" | "ready" | "failed";

export interface NormalizedAttachmentFile {
  readonly file: File;
  readonly kind: ComposerAttachmentKind;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
}

export interface ComposerAttachmentItem extends NormalizedAttachmentFile {
  readonly id: string;
  readonly previewUrl: string | null;
  readonly status: ComposerAttachmentStatus;
  readonly uploaded: ChatAttachment | null;
  readonly error: string | null;
}

export interface ComposerSendReadiness {
  readonly hasContent: boolean;
  readonly uploading: boolean;
  readonly hasFailed: boolean;
  readonly canSend: boolean;
}

const MAX_NAME_CHARS = 255;

const EXT_TO_IMAGE_MIME: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

const MIME_TO_EXT: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

function inferMimeType(file: File): string {
  const raw = file.type.trim().toLowerCase();
  if (raw.length > 0) return raw;
  const dot = file.name.lastIndexOf(".");
  if (dot >= 0) {
    const inferred = EXT_TO_IMAGE_MIME[file.name.slice(dot + 1).toLowerCase()];
    if (inferred) return inferred;
  }
  return "application/octet-stream";
}

function sanitizeName(rawName: string, mimeType: string, index: number): string {
  const trimmed = rawName.trim();
  if (trimmed.length > 0) return trimmed.slice(0, MAX_NAME_CHARS);
  const ext = MIME_TO_EXT[mimeType];
  return ext ? `pasted-image-${String(index + 1)}.${ext}` : `attachment-${String(index + 1)}`;
}

function normalizeAttachmentFile(file: File, index = 0): NormalizedAttachmentFile {
  const mimeType = inferMimeType(file);
  const kind: ComposerAttachmentKind = isProviderSendTurnSupportedImageMimeType(mimeType) ? "image" : "file";
  const name = sanitizeName(file.name, mimeType, index);
  return { file, kind, name, mimeType, sizeBytes: file.size };
}

export function formatBytes(sizeBytes: number): string {
  if (sizeBytes <= 0) return "0 B";
  const kb = Math.max(1, Math.ceil(sizeBytes / 1024));
  return kb >= 1024 ? `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB` : `${String(kb)} KB`;
}

function singleFileError(entry: NormalizedAttachmentFile): string | null {
  if (entry.sizeBytes < 1) return `"${entry.name}" is empty and cannot be attached.`;
  const maxBytes = entry.kind === "image" ? PROVIDER_SEND_TURN_MAX_IMAGE_BYTES : PROVIDER_SEND_TURN_MAX_FILE_BYTES;
  return entry.sizeBytes > maxBytes ? `"${entry.name}" exceeds the ${formatBytes(maxBytes)} limit.` : null;
}

function validateAttachmentBatch(
  existing: readonly Pick<ComposerAttachmentItem, "kind" | "mimeType" | "sizeBytes">[],
  incoming: readonly NormalizedAttachmentFile[],
): { readonly accepted: NormalizedAttachmentFile[]; readonly errors: string[] } {
  const accepted: NormalizedAttachmentFile[] = [];
  const errors: string[] = [];
  const running = existing.map((item) => ({ type: item.kind, mimeType: item.mimeType, sizeBytes: item.sizeBytes }));

  for (const entry of incoming) {
    const fileErr = singleFileError(entry);
    if (fileErr) {
      errors.push(fileErr);
      continue;
    }
    const candidate = { type: entry.kind, mimeType: entry.mimeType, sizeBytes: entry.sizeBytes };
    const batchErr = getProviderAttachmentLimitError([...running, candidate]);
    if (batchErr) {
      if (!errors.includes(batchErr)) errors.push(batchErr);
      continue;
    }
    running.push(candidate);
    accepted.push(entry);
  }
  return { accepted, errors };
}

export function composerSendReadiness(
  text: string,
  items: readonly Pick<ComposerAttachmentItem, "status">[],
): ComposerSendReadiness {
  const hasContent = text.trim().length > 0 || items.length > 0;
  const uploading = items.some((item) => item.status === "uploading");
  const hasFailed = items.some((item) => item.status === "failed");
  return { hasContent, uploading, hasFailed, canSend: hasContent && !uploading && !hasFailed };
}

function revokePreview(url: string | null): void {
  if (url) URL.revokeObjectURL(url);
}

export class ComposerAttachmentsController {
  items = $state<ComposerAttachmentItem[]>([]);
  intakeError = $state<string | null>(null);

  #envId: EnvironmentId;
  readonly #controllers = new SvelteMap<string, AbortController>();
  readonly #uploadedEnv = new SvelteMap<string, EnvironmentId>();
  #seq = 0;

  constructor(initialEnvId: EnvironmentId) {
    this.#envId = initialEnvId;
  }

  addFiles(files: readonly File[]): void {
    if (files.length === 0) return;
    const baseIndex = this.items.length;
    const normalized = files.map((file, i) => normalizeAttachmentFile(file, baseIndex + i));
    const { accepted, errors } = validateAttachmentBatch(this.items, normalized);
    this.intakeError = errors.length > 0 ? errors.join(" ") : null;
    for (const entry of accepted) {
      const item = this.#createItem(entry);
      this.items = [...this.items, item];
      void this.#upload(item);
    }
  }

  retry(localId: string): void {
    const item = this.items.find((entry) => entry.id === localId);
    if (item?.status !== "failed") return;
    this.intakeError = null;
    this.#patch(localId, { status: "uploading", error: null, uploaded: null });
    void this.#upload(item);
  }

  remove(localId: string): void {
    const item = this.items.find((entry) => entry.id === localId);
    if (!item) return;
    this.#abort(localId);
    this.#deleteRemote(localId, item.uploaded);
    revokePreview(item.previewUrl);
    this.items = this.items.filter((entry) => entry.id !== localId);
    if (this.items.length === 0) this.intakeError = null;
  }

  takeReady(): readonly ChatAttachment[] {
    return this.items.flatMap((item) => (item.status === "ready" && item.uploaded ? [item.uploaded] : []));
  }

  clearAfterSend(): void {
    for (const controller of this.#controllers.values()) controller.abort();
    this.#controllers.clear();
    this.#uploadedEnv.clear();
    for (const item of this.items) revokePreview(item.previewUrl);
    this.items = [];
    this.intakeError = null;
  }

  setEnvironment(nextEnvId: EnvironmentId): void {
    if (nextEnvId === this.#envId) return;
    const current = this.items;
    for (const item of current) {
      this.#abort(item.id);
      this.#deleteRemote(item.id, item.uploaded);
    }
    this.#envId = nextEnvId;
    if (current.length === 0) return;
    this.items = current.map((item) => ({ ...item, status: "uploading", uploaded: null, error: null }));
    for (const item of this.items) void this.#upload(item);
  }

  dispose(): void {
    for (const item of this.items) {
      this.#abort(item.id);
      this.#deleteRemote(item.id, item.uploaded);
      revokePreview(item.previewUrl);
    }
    this.#controllers.clear();
    this.#uploadedEnv.clear();
    this.items = [];
  }

  #createItem(entry: NormalizedAttachmentFile): ComposerAttachmentItem {
    this.#seq += 1;
    const id = `att-${String(this.#seq)}-${crypto.randomUUID().slice(0, 8)}`;
    const previewUrl = entry.kind === "image" ? URL.createObjectURL(entry.file) : null;
    return { ...entry, id, previewUrl, status: "uploading", uploaded: null, error: null };
  }

  #abort(localId: string): void {
    const controller = this.#controllers.get(localId);
    if (!controller) return;
    this.#controllers.delete(localId);
    controller.abort();
  }

  #deleteRemote(localId: string, uploaded: ChatAttachment | null): void {
    const envId = this.#uploadedEnv.get(localId);
    this.#uploadedEnv.delete(localId);
    if (uploaded && envId) deleteAttachmentUpload(envId, uploaded.id);
  }

  #patch(localId: string, patch: Partial<Pick<ComposerAttachmentItem, "status" | "uploaded" | "error">>): void {
    this.items = this.items.map((entry) => (entry.id === localId ? { ...entry, ...patch } : entry));
  }

  async #upload(item: ComposerAttachmentItem): Promise<void> {
    this.#abort(item.id);
    const envId = this.#envId;
    const controller = new AbortController();
    this.#controllers.set(item.id, controller);
    try {
      const uploaded = await uploadAttachment(envId, {
        file: item.file,
        kind: item.kind,
        name: item.name,
        mimeType: item.mimeType,
        signal: controller.signal,
      });
      if (this.#controllers.get(item.id) !== controller || controller.signal.aborted) {
        deleteAttachmentUpload(envId, uploaded.id);
        return;
      }
      this.#controllers.delete(item.id);
      this.#uploadedEnv.set(item.id, envId);
      this.#patch(item.id, { status: "ready", uploaded, error: null });
    } catch (cause) {
      if (this.#controllers.get(item.id) !== controller || controller.signal.aborted) return;
      this.#controllers.delete(item.id);
      this.#patch(item.id, {
        status: "failed",
        uploaded: null,
        error: cause instanceof Error ? cause.message : String(cause),
      });
    }
  }
}

const MAX_DRAFT_ATTACHMENT_CONTROLLERS = 30;
// eslint-disable-next-line svelte/prefer-svelte-reactivity -- module-level LRU registry outliving Composer mounts
const draftAttachmentRegistry = new Map<string, ComposerAttachmentsController>();

/** Acquire a draft-scoped attachment controller that outlives Composer unmounts and chat switches. */
export function acquireComposerAttachments(
  draftKey: string,
  environmentId: EnvironmentId,
): ComposerAttachmentsController {
  const existing = draftAttachmentRegistry.get(draftKey);
  if (existing) {
    draftAttachmentRegistry.delete(draftKey);
    draftAttachmentRegistry.set(draftKey, existing);
    existing.setEnvironment(environmentId);
    return existing;
  }
  const created = new ComposerAttachmentsController(environmentId);
  draftAttachmentRegistry.set(draftKey, created);
  while (draftAttachmentRegistry.size > MAX_DRAFT_ATTACHMENT_CONTROLLERS) {
    const oldestKey = draftAttachmentRegistry.keys().next().value;
    if (oldestKey === undefined || oldestKey === draftKey) break;
    const evicted = draftAttachmentRegistry.get(oldestKey);
    draftAttachmentRegistry.delete(oldestKey);
    evicted?.dispose();
  }
  return created;
}

/** Drop a draft controller from the registry once it has no pending attachments (keeps non-empty drafts alive). */
export function releaseEmptyComposerAttachments(draftKey: string): void {
  const existing = draftAttachmentRegistry.get(draftKey);
  if (!existing || existing.items.length > 0) return;
  draftAttachmentRegistry.delete(draftKey);
  existing.dispose();
}

/** Clear all cached draft attachment controllers (for tests). */
export function resetComposerAttachmentsRegistryForTest(): void {
  for (const controller of draftAttachmentRegistry.values()) controller.dispose();
  draftAttachmentRegistry.clear();
}
