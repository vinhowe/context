// Every file main writes goes through here: written beside, then renamed into place, so a crash
// mid-write never leaves a torn file (a torn content-addressed asset would be wrong forever).
import { renameSync, writeFileSync } from "node:fs";

export function writeAtomic(path: string, data: string | Buffer): void {
  const tmp = `${path}.${String(process.pid)}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}
