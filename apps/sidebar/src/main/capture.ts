// Screen capture → asset store. macOS's own interactive picker (region / window / Esc to cancel),
// so it behaves exactly like ⌘⇧4. Assets are content-addressed: <sha256>.<ext>.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nativeImage } from "electron";
import type { Attachment } from "$shared/model";

export function captureRegion(): Promise<Buffer | null> {
  const tmp = join(tmpdir(), `sidebar-capture-${process.pid}-${Date.now()}.png`);
  return new Promise((resolve) => {
    // -i interactive (space toggles window mode), -x no sound, -o no window shadow.
    execFile("/usr/sbin/screencapture", ["-i", "-x", "-o", "-t", "png", tmp], () => {
      if (!existsSync(tmp)) return resolve(null); // cancelled
      const buf = readFileSync(tmp);
      rmSync(tmp, { force: true });
      resolve(buf.length > 0 ? buf : null);
    });
  });
}

export function storeAsset(assetsDir: string, buf: Buffer, ext = "png"): Attachment {
  const sha = createHash("sha256").update(buf).digest("hex");
  const file = join(assetsDir, `${sha}.${ext}`);
  if (!existsSync(file)) writeFileSync(file, buf);
  const { width, height } = nativeImage.createFromBuffer(buf).getSize();
  return { kind: "image", sha, ext, width: width || undefined, height: height || undefined };
}
