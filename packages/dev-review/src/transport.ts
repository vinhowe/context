// Pluggable transport contract for @context/dev-review (Vite HTTP, Electron IPC, or direct hub HTTP).
import {
  fetchBuildInfo,
  parseBuildInfoSummary,
  type BuildIncludedIssue,
  type BuildInfoSummary,
} from "@context/issues/client";
import { mimeToAssetExt, type CopyEntry, type CopyStatus, type IssueStatus } from "@context/issues/core";

export type FeedbackIntent = "remove" | "change" | "move" | "style" | "note";

export type FeedbackStatus = IssueStatus;
export type ReviewBuildIssue = BuildIncludedIssue;
export type ReviewBuildSummary = BuildInfoSummary;
export { parseBuildInfoSummary as parseReviewBuildSummary };

export interface FeedbackPin {
  id: string;
  createdAt: string;
  status: FeedbackStatus;
  app?: string | undefined;
  branch?: string | undefined;
  commit?: string | undefined;
  intent: FeedbackIntent;
  note: string;
  copyId: string | null;
  svelteLoc: string | null;
  selector: string;
  text: string;
  attachmentCount?: number | undefined;
}

export interface ReviewImageInput {
  bytes: Uint8Array;
  ext: string;
  caption?: string | undefined;
  /** Optional clip length in milliseconds for short area video attachments. */
  durationMs?: number | undefined;
}

export interface ReviewVideoSource {
  stream: MediaStream;
  /** When false, the stream is shared/cached by the host and must not be stopped by the recorder. */
  owned?: boolean | undefined;
}

export interface ReviewPinInput {
  app?: string | undefined;
  branch?: string | undefined;
  commit?: string | undefined;
  intent: FeedbackIntent;
  note: string;
  body?: string | undefined;
  status?: "open" | "later" | undefined;
  copyId?: string | null | undefined;
  svelteLoc?: string | null | undefined;
  selector?: string | undefined;
  text?: string | undefined;
  image?: ReviewImageInput | undefined;
  images?: readonly ReviewImageInput[] | undefined;
}

export interface ReviewPendingUpdate {
  readonly sha: string;
  readonly commit?: string | undefined;
  readonly branch?: string | undefined;
  readonly dirty?: boolean | undefined;
  readonly reloadOnly?: boolean | undefined;
  readonly subject: string;
  readonly builtAt: string;
}

export interface ReviewSnapshot {
  pins: FeedbackPin[];
  copy?: Record<string, CopyEntry> | undefined;
  branch?: string | undefined;
  commit?: string | undefined;
  dirty?: boolean | undefined;
  label?: string | undefined;
}

export interface ReviewCaptureRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ReviewTransport {
  load(): Promise<ReviewSnapshot>;
  createPin(input: ReviewPinInput): Promise<FeedbackPin | null>;
  dismissPin(id: string): Promise<boolean>;
  saveCopy?(
    id: string,
    update: { status: CopyStatus; template?: string; variants?: Record<string, string> },
    meta?: { app?: string | undefined; branch?: string | undefined },
  ): Promise<CopyEntry | null>;
  captureScreenshot?(rect?: ReviewCaptureRect): Promise<ReviewImageInput | null>;
  acquireVideoStream?(): Promise<ReviewVideoSource | null>;
  loadBuildSummary?(sha: string, app?: string): Promise<ReviewBuildSummary | null>;
  loadPendingUpdate?(): Promise<ReviewPendingUpdate | null>;
  onPendingUpdateChanged?(cb: (update: ReviewPendingUpdate | null) => void): (() => void) | void;
  restartToUpdate?(): void;
  openTracker?(issueId?: string): void;
}

export function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + CHUNK)));
  }
  return btoa(parts.join(""));
}

export function base64ToBytes(encoded: string): Uint8Array | null {
  try {
    const bin = atob(encoded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export async function readImageFile(file: File): Promise<ReviewImageInput> {
  const ext = file.type.startsWith("image/") ? mimeToAssetExt(file.type) : "png";
  return { bytes: new Uint8Array(await file.arrayBuffer()), ext };
}

/** Keep Tab / Shift+Tab cycling inside a popover or dialog container. */
export function cycleContainerTab(e: KeyboardEvent, container: HTMLElement | null | undefined): void {
  if (e.key !== "Tab" || !container) return;
  const nodes = [
    ...container.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ];
  if (nodes.length === 0) return;
  const idx = nodes.indexOf(document.activeElement as HTMLElement);
  const next = e.shiftKey ? (idx <= 0 ? nodes.length - 1 : idx - 1) : idx < 0 || idx >= nodes.length - 1 ? 0 : idx + 1;
  e.preventDefault();
  nodes[next]?.focus();
}

/** Extract all pasted image files from a ClipboardEvent, in order. */
export async function readPastedImages(event: ClipboardEvent): Promise<ReviewImageInput[]> {
  const items = event.clipboardData?.items;
  if (!items) return [];
  const out: ReviewImageInput[] = [];
  for (const item of items) {
    if (!item.type.startsWith("image/")) continue;
    const file = item.getAsFile();
    if (!file) continue;
    out.push(await readImageFile(file));
  }
  return out;
}

/** Extract the first pasted image file from a ClipboardEvent, if any. */
export async function readPastedImage(event: ClipboardEvent): Promise<ReviewImageInput | null> {
  const images = await readPastedImages(event);
  return images[0] ?? null;
}

const nonEmptyString = (v: unknown): string | undefined => (typeof v === "string" && v.length > 0 ? v : undefined);

function httpLoadBuildSummary(sha: string, app?: string): Promise<ReviewBuildSummary | null> {
  return fetchBuildInfo("", sha, { app });
}

async function httpLoad(feedbackEndpoint: string): Promise<ReviewSnapshot> {
  if (!feedbackEndpoint) return { pins: [] };
  const res = await fetch(feedbackEndpoint);
  if (!res.ok) return { pins: [] };
  const data = (await res.json()) as {
    pins?: FeedbackPin[];
    copy?: Record<string, CopyEntry>;
    branch?: string;
    commit?: string;
    dirty?: boolean;
    feedbackPath?: string;
  };
  const branch = nonEmptyString(data.branch);
  const commit = nonEmptyString(data.commit);
  const label = nonEmptyString(data.feedbackPath);
  return {
    pins: Array.isArray(data.pins) ? data.pins : [],
    ...(data.copy ? { copy: data.copy } : {}),
    ...(branch ? { branch } : {}),
    ...(commit ? { commit } : {}),
    ...(typeof data.dirty === "boolean" ? { dirty: data.dirty } : {}),
    ...(label ? { label } : {}),
  };
}

function serializePinImage(img: ReviewImageInput): { base64: string; ext: string; caption?: string } {
  return {
    base64: bytesToBase64(img.bytes),
    ext: img.ext,
    ...(img.caption ? { caption: img.caption } : {}),
  };
}

async function httpCreatePin(feedbackEndpoint: string, input: ReviewPinInput): Promise<FeedbackPin | null> {
  if (!feedbackEndpoint) return null;
  const { image, images, ...rest } = input;
  const rawImages = images && images.length > 0 ? images : image ? [image] : [];
  const serialized = rawImages.map(serializePinImage);
  const res = await fetch(feedbackEndpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...rest, ...(serialized.length > 0 ? { images: serialized } : {}) }),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { pin?: FeedbackPin };
  return data.pin ?? null;
}

async function httpSaveCopy(
  copyEndpoint: string,
  id: string,
  update: { status: CopyStatus; template?: string; variants?: Record<string, string> },
  meta?: { app?: string | undefined; branch?: string | undefined },
): Promise<CopyEntry | null> {
  if (!copyEndpoint) return null;
  const res = await fetch(copyEndpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id, ...update, ...(meta?.app ? { app: meta.app } : {}) }),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { entry?: CopyEntry };
  return data.entry ?? null;
}

/** Default HTTP transport talking to Vite devReviewPlugin (`/__dev/feedback` + `/__copy/review`). */
export function createHttpReviewTransport(
  feedbackEndpoint = "/__dev/feedback",
  copyEndpoint = "/__copy/review",
): ReviewTransport {
  return {
    load: () => httpLoad(feedbackEndpoint),
    createPin: (input) => httpCreatePin(feedbackEndpoint, input),
    async dismissPin(id) {
      if (!feedbackEndpoint) return false;
      const res = await fetch(`${feedbackEndpoint}?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      return res.ok;
    },
    saveCopy: (id, update, meta) => httpSaveCopy(copyEndpoint, id, update, meta),
    loadBuildSummary: (sha, app) => httpLoadBuildSummary(sha, app),
  };
}
