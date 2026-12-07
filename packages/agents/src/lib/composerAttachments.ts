/**
 * Pure normalization, validation, and send-readiness logic for composer image/file attachments.
 */
import {
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  getProviderAttachmentLimitError,
  isProviderSendTurnSupportedImageMimeType,
  type ChatAttachment,
} from "@t3tools/contracts";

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
    const ext = file.name.slice(dot + 1).toLowerCase();
    const inferred = EXT_TO_IMAGE_MIME[ext];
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

/** Normalizes a pasted/dropped/selected File into the server's image vs file attachment metadata. */
export function normalizeAttachmentFile(file: File, index = 0): NormalizedAttachmentFile {
  const mimeType = inferMimeType(file);
  const kind: ComposerAttachmentKind = isProviderSendTurnSupportedImageMimeType(mimeType) ? "image" : "file";
  const name = sanitizeName(file.name, mimeType, index);
  return { file, kind, name, mimeType, sizeBytes: file.size };
}

/** Formats byte counts compactly (matches T3 Code's rounding: 1023.5 KB -> 1.0 MB). */
export function formatBytes(sizeBytes: number): string {
  if (sizeBytes <= 0) return "0 B";
  const kb = Math.max(1, Math.ceil(sizeBytes / 1024));
  return kb >= 1024 ? `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB` : `${String(kb)} KB`;
}

function singleFileError(entry: NormalizedAttachmentFile): string | null {
  if (entry.sizeBytes < 1) return `"${entry.name}" is empty and cannot be attached.`;
  const maxBytes = entry.kind === "image" ? PROVIDER_SEND_TURN_MAX_IMAGE_BYTES : PROVIDER_SEND_TURN_MAX_FILE_BYTES;
  if (entry.sizeBytes > maxBytes) {
    return `"${entry.name}" exceeds the ${formatBytes(maxBytes)} limit.`;
  }
  return null;
}

/** Validates incoming files against per-file and combined provider attachment limits. */
export function validateAttachmentBatch(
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

/** Whether the composer has sendable content (text or attachments) and all uploads are ready. */
export function composerSendReadiness(
  text: string,
  items: readonly Pick<ComposerAttachmentItem, "status">[],
): ComposerSendReadiness {
  const hasContent = text.trim().length > 0 || items.length > 0;
  const uploading = items.some((item) => item.status === "uploading");
  const hasFailed = items.some((item) => item.status === "failed");
  return { hasContent, uploading, hasFailed, canSend: hasContent && !uploading && !hasFailed };
}
