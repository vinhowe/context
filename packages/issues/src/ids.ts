// Web Crypto ID & SHA-256 helpers shared by browsers and Node 20+ (zero `node:crypto` imports).
import { ISSUE_ASSET_EXT, ISSUE_ID_PREFIX, type IssueAttachment } from "./types.ts";

function randomHex(byteCount: number): string {
  const bytes = new Uint8Array(byteCount);
  globalThis.crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const newIssueId = (): string => `${ISSUE_ID_PREFIX}${randomHex(3)}`;

export const newOpId = (): string => `op-${Date.now().toString(36)}-${randomHex(4)}`;

/** Compute lowercase hex SHA-256 digest of `bytes` using Web Crypto. */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", copy.buffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Normalize an image/video MIME type (e.g. `"image/jpeg"`) into a safe asset extension. */
export function mimeToAssetExt(mime: string, fallback = "png"): string {
  const slash = mime.indexOf("/");
  const sub = (slash >= 0 ? mime.slice(slash + 1) : mime).toLowerCase().split(";")[0]?.trim() ?? "";
  const mapped = sub.replace("jpeg", "jpg").replace("svg+xml", "svg");
  return ISSUE_ASSET_EXT.test(mapped) ? mapped : fallback;
}

/** Deduplicate attachments by `sha.ext` preserving first-seen order. */
export function dedupAttachments(attachments: readonly IssueAttachment[]): IssueAttachment[] {
  const seen = new Set<string>();
  const out: IssueAttachment[] = [];
  for (const att of attachments) {
    const key = `${att.sha}.${att.ext}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(att);
  }
  return out;
}
