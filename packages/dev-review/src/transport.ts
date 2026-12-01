// Pluggable transport contract for @context/dev-review (Vite HTTP, Electron IPC, or direct hub HTTP).
import type { CopyEntry, CopyStatus } from "./toml.js";

export type FeedbackIntent = "remove" | "change" | "move" | "style" | "note";

export type FeedbackStatus = "later" | "open" | "in_progress" | "verify" | "closed" | "dismissed";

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

export interface ReviewSnapshot {
  pins: FeedbackPin[];
  copy?: Record<string, CopyEntry> | undefined;
  branch?: string | undefined;
  commit?: string | undefined;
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
  openTracker?(issueId?: string): void;
}

function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + CHUNK)));
  }
  return btoa(parts.join(""));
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
    const rawExt = item.type.slice("image/".length).toLowerCase().replace("jpeg", "jpg").replace("svg+xml", "svg");
    const ext = /^[a-z0-9]{1,8}$/.test(rawExt) ? rawExt : "png";
    out.push({ bytes: new Uint8Array(await file.arrayBuffer()), ext });
  }
  return out;
}

/** Extract the first pasted image file from a ClipboardEvent, if any. */
export async function readPastedImage(event: ClipboardEvent): Promise<ReviewImageInput | null> {
  const images = await readPastedImages(event);
  return images[0] ?? null;
}

const nonEmptyString = (v: unknown): string | undefined => (typeof v === "string" && v.length > 0 ? v : undefined);

async function httpLoad(feedbackEndpoint: string): Promise<ReviewSnapshot> {
  if (!feedbackEndpoint) return { pins: [] };
  const res = await fetch(feedbackEndpoint);
  if (!res.ok) return { pins: [] };
  const data = (await res.json()) as {
    pins?: FeedbackPin[];
    copy?: Record<string, CopyEntry>;
    branch?: string;
    commit?: string;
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
  };
}
