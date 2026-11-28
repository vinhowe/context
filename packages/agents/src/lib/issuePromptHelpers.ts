/**
 * Prompt-bar image upload, local blob preview, and submit-time annotation baking helpers.
 */
import { renderAnnotatedShot, type NormBox, type ShotMode } from "@context/dev-review";
import type { IssueAttachment } from "@context/issues/core";

import type { IssueAppId } from "./issueApps";
import { replaceAssetUri, type PendingAttachmentRef } from "./issueAttachments";
import { resolveIssueCommit } from "./issueCommit";
import { sha256Hex, type IssuePromptMode, type IssuePromptSubmitPayload, type PromptImage } from "./issues-helpers";
import { issuesStore } from "./issues.svelte";

export interface TrackedPendingAttachment extends PendingAttachmentRef {
  readonly bytes?: Uint8Array | undefined;
  readonly uploaded: boolean;
}

export interface PromptEditorHandle {
  readonly enter: () => void;
  readonly setText: (next: string) => void;
  readonly insertCitation: (att: {
    readonly sha: string;
    readonly ext: string;
    readonly caption?: string | undefined;
  }) => void;
  readonly clearPopups: () => void;
}

export interface ActiveShotState {
  readonly image: PromptImage;
  readonly sha: string;
  readonly ext: string;
  readonly boxes: readonly NormBox[];
  readonly shotMode: ShotMode;
}

const MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  avif: "image/avif",
};

export function promptIssueId(mode: IssuePromptMode): string | null {
  return mode.kind === "new" ? null : mode.issueId;
}

export function createObjectPreviewUrl(bytes: Uint8Array, ext: string): string | undefined {
  if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return undefined;
  const mime = MIME_BY_EXT[ext.toLowerCase()] ?? "image/png";
  return URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: mime }));
}

export function revokePreviewUrls(items: readonly TrackedPendingAttachment[]): void {
  if (typeof URL === "undefined" || typeof URL.revokeObjectURL !== "function") return;
  for (const item of items) {
    if (item.previewUrl?.startsWith("blob:")) URL.revokeObjectURL(item.previewUrl);
  }
}

/** Hash and immediately upload a pasted/captured image so it can be cited inline right away. */
export async function uploadPromptImage(img: PromptImage, caption: string): Promise<TrackedPendingAttachment> {
  const sha = await sha256Hex(img.bytes);
  const previewUrl = createObjectPreviewUrl(img.bytes, img.ext);
  const uploaded = await issuesStore.uploadAsset(img.bytes, img.ext);
  return {
    sha: uploaded?.sha ?? sha,
    ext: uploaded?.ext ?? img.ext,
    caption,
    previewUrl,
    bytes: img.bytes,
    uploaded: uploaded !== null,
  };
}

/** Bake annotations on the active shot if needed, uploading the baked bytes and rewriting text refs. */
export async function bakeActiveShot(
  rawText: string,
  pending: readonly TrackedPendingAttachment[],
  activeShot: ActiveShotState | null,
): Promise<{ readonly text: string; readonly pending: readonly TrackedPendingAttachment[] }> {
  if (!activeShot || activeShot.boxes.length === 0) return { text: rawText, pending };
  const baked = await renderAnnotatedShot(activeShot.image, activeShot.boxes, activeShot.shotMode);
  const uploaded = await issuesStore.uploadAsset(baked.bytes, baked.ext);
  if (!uploaded) return { text: rawText, pending };
  const oldName = `${activeShot.sha}.${activeShot.ext}`;
  const newName = `${uploaded.sha}.${uploaded.ext}`;
  const nextText = replaceAssetUri(rawText, oldName, newName);
  const previewUrl = createObjectPreviewUrl(baked.bytes, uploaded.ext);
  const nextPending = pending.map((item) =>
    `${item.sha}.${item.ext}` === oldName
      ? { ...item, sha: uploaded.sha, ext: uploaded.ext, bytes: baked.bytes, previewUrl, uploaded: true }
      : item,
  );
  return { text: nextText, pending: nextPending };
}

/** Ensure every pending attachment is uploaded and return deduplicated `IssueAttachment` records. */
export async function finalizePromptAttachments(
  rawText: string,
  pending: readonly TrackedPendingAttachment[],
  activeShot: ActiveShotState | null,
): Promise<{ readonly text: string; readonly attachments: readonly IssueAttachment[] }> {
  const baked = await bakeActiveShot(rawText, pending, activeShot);
  const seen = new Set<string>();
  const attachments: IssueAttachment[] = [];
  for (const item of baked.pending) {
    let sha = item.sha;
    let ext = item.ext;
    if (!item.uploaded && item.bytes) {
      const retry = await issuesStore.uploadAsset(item.bytes, item.ext);
      if (retry) {
        sha = retry.sha;
        ext = retry.ext;
      }
    }
    const key = `${sha}.${ext}`;
    if (seen.has(key)) continue;
    seen.add(key);
    attachments.push(item.caption ? { sha, ext, caption: item.caption } : { sha, ext });
  }
  return { text: baked.text, attachments };
}

/** Build a `<sha>.<ext> -> blob:` map for live preview resolution inside CM6. */
export function buildLocalPreviewMap(items: readonly TrackedPendingAttachment[]): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  for (const item of items) {
    if (item.previewUrl) map.set(`${item.sha.toLowerCase()}.${item.ext.toLowerCase()}`, item.previewUrl);
  }
  return map;
}

/** Bake any annotations on the previous shot, upload the new image, and append it to pending. */
export async function appendPastedShot(
  rawText: string,
  pending: readonly TrackedPendingAttachment[],
  prevShot: ActiveShotState | null,
  img: PromptImage,
): Promise<{
  readonly text: string;
  readonly pending: readonly TrackedPendingAttachment[];
  readonly entry: TrackedPendingAttachment;
}> {
  const baked = prevShot && prevShot.boxes.length > 0 ? await bakeActiveShot(rawText, pending, prevShot) : null;
  const basePending = baked ? [...baked.pending] : [...pending];
  const nextText = baked ? baked.text : rawText;
  const caption = basePending.length === 0 ? "screenshot" : `screenshot ${String(basePending.length + 1)}`;
  const entry = await uploadPromptImage(img, caption);
  const key = `${entry.sha}.${entry.ext}`;
  const nextPending = basePending.some((p) => `${p.sha}.${p.ext}` === key) ? basePending : [...basePending, entry];
  return { text: nextText, pending: nextPending, entry };
}

/** Strip non-serializable fields from pending attachments for draft persistence. */
export function toDraftAttachments(items: readonly TrackedPendingAttachment[]): IssueAttachment[] {
  return items.map(({ sha, ext, caption }) => (caption ? { sha, ext, caption } : { sha, ext }));
}

export interface SubmitPromptContext {
  readonly mode: IssuePromptMode;
  readonly raw: string;
  readonly app: IssueAppId | null;
  readonly later: boolean;
  readonly blockedBySelected: boolean;
  readonly stayOpen: boolean;
  readonly pending: readonly TrackedPendingAttachment[];
  readonly activeShot: ActiveShotState | null;
  readonly legacyImage: {
    readonly image: PromptImage;
    readonly boxes: readonly NormBox[];
    readonly shotMode: ShotMode;
  } | null;
}

/** Finalize pending/annotated images and construct the submission payload. */
export async function prepareSubmitPayload(ctx: SubmitPromptContext): Promise<IssuePromptSubmitPayload> {
  const commitMode = ctx.mode.kind === "new" || ctx.mode.kind === "edit";
  const finalized = await finalizePromptAttachments(ctx.raw, ctx.pending, ctx.activeShot);
  const bakedLegacy = ctx.legacyImage
    ? await renderAnnotatedShot(ctx.legacyImage.image, ctx.legacyImage.boxes, ctx.legacyImage.shotMode)
    : undefined;
  const resolved = resolveIssueCommit(finalized.text, commitMode, ctx.app);
  const blockedBy =
    ctx.mode.kind === "new" && ctx.blockedBySelected && ctx.mode.blocker ? [ctx.mode.blocker.id] : undefined;
  return {
    ...resolved,
    later: ctx.later,
    ...(blockedBy ? { blockedBy } : {}),
    ...(bakedLegacy ? { image: bakedLegacy } : {}),
    ...(finalized.attachments.length > 0 ? { attachments: finalized.attachments } : {}),
    ...(ctx.stayOpen ? { keepOpen: true } : {}),
  };
}
