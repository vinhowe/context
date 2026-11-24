// Screen capture → asset store (the renderer makes it an entry). macOS's own interactive picker (region / window / Esc
// to cancel), so it behaves exactly like ⌘⇧4. Assets are content-addressed: <sha256>.<ext>.
import { execFile } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CaptureResult } from "$shared/ipc";
import type { Assets } from "./assets.js";
import { usedMain } from "./usage.js";

function captureRegion(): Promise<Buffer | null> {
  const tmp = join(tmpdir(), `sidebar-capture-${String(process.pid)}-${String(Date.now())}.png`);
  return new Promise((resolve) => {
    // -i interactive (space toggles window mode), -x no sound, -o no window shadow.
    execFile("/usr/sbin/screencapture", ["-i", "-x", "-o", "-t", "png", tmp], () => {
      if (!existsSync(tmp)) {
        resolve(null); // cancelled
        return;
      }
      const buf = readFileSync(tmp);
      rmSync(tmp, { force: true });
      resolve(buf.length > 0 ? buf : null);
    });
  });
}

/** A screen region, kept as a picture (the renderer writes its entry, where you are). */
export async function capture(assets: Assets): Promise<CaptureResult> {
  const buf = await captureRegion();
  if (!buf) {
    usedMain("capture.cancel");
    return { cancelled: true };
  }
  return { attachment: assets.store(buf) };
}
