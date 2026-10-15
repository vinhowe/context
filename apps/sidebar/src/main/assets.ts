// The asset store: pictures kept by their content, `<sha256>.<ext>`, in the log's assets folder;
// they reach the hub and other devices with the events that name them (sync-assets.ts). A
// screenshot (capture.ts) or a picture pasted or dropped into an editor (imagepaste.ts) lands here.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { nativeImage } from "electron";
import { assetName } from "@note-agent/hub/protocol";
import type { Attachment } from "$shared/model";
import { writeAtomic } from "./files.js";

/** The most a picture pasted may be (bytes). */
export const MAX_ASSET = 25 * 1024 * 1024;

export function storeAsset(assetsDir: string, buf: Buffer, ext = "png"): Attachment {
  const sha = createHash("sha256").update(buf).digest("hex");
  const file = join(assetsDir, assetName({ sha, ext }));
  if (!existsSync(file)) writeAtomic(file, buf);
  const { width, height } = nativeImage.createFromBuffer(buf).getSize();
  return { kind: "image", sha, ext, ...(width ? { width } : {}), ...(height ? { height } : {}) };
}
