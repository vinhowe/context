// Screen capture → asset store → an entry. macOS's own interactive picker (region / window / Esc
// to cancel), so it behaves exactly like ⌘⇧4. Assets are content-addressed: <sha256>.<ext>.
import { execFile } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newId } from "$shared/ids";
import type { CaptureResult } from "$shared/ipc";
import type { Draft, Id } from "$shared/model";
import { storeAsset } from "./assets.js";
import type { EventLog } from "./store.js";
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

/** Capture into a thread (default: the one you're in) as a new entry, committed by the renderer. */
export async function captureInto(
  log: EventLog,
  thread: Id | undefined,
  commit: (drafts: Draft[]) => void,
): Promise<CaptureResult> {
  const buf = await captureRegion();
  if (!buf) {
    usedMain("capture.cancel");
    return { cancelled: true };
  }
  const attachment = storeAsset(log.assetsDir, buf);
  const entry = newId();
  const target = thread ?? log.model.current?.id;
  const drafts: Draft[] = [{ type: "create", data: { entry, text: "", attachments: [attachment] } }];
  if (target) drafts.push({ type: "file", data: { entry, thread: target } });
  commit(drafts);
  return { entry };
}
