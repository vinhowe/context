// Every file main writes goes through here: written beside, then renamed into place, so a crash
// mid-write never leaves a torn file (a torn content-addressed asset would be wrong forever).
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export function writeAtomic(path: string, data: string | Buffer): void {
  const tmp = `${path}.${String(process.pid)}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

export function readJson<T>(path: string, fallback: T, parse?: (raw: unknown) => T): T {
  try {
    const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
    return parse ? parse(raw) : (raw as T);
  } catch {
    return fallback;
  }
}

export function writeJson(
  path: string,
  value: unknown,
  opts?: { pretty?: boolean; onError?: (err: unknown) => void },
): void {
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeAtomic(path, opts?.pretty ? `${JSON.stringify(value, null, 2)}\n` : JSON.stringify(value));
  } catch (err) {
    opts?.onError?.(err);
  }
}
