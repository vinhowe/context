// Shared offline-first content-addressed asset upload queue (personal `/assets/` & `/issues/assets/`).
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { readJson, writeJson } from "./files.js";

export const sha256 = (buf: Buffer): string => createHash("sha256").update(buf).digest("hex");

export class AssetUploadQueue {
  private unsent: string[];
  constructor(
    private readonly file: string,
    validName: RegExp,
    private readonly target: { pathOf: (n: string) => string; urlOf: (n: string) => string; timeoutMs?: number },
  ) {
    this.unsent = readJson<string[]>(file, [], (raw) =>
      Array.isArray(raw) ? raw.filter((n): n is string => typeof n === "string" && validName.test(n)) : [],
    );
  }
  enqueue(name: string): void {
    if (this.unsent.includes(name)) return;
    this.unsent.push(name);
    writeJson(this.file, this.unsent);
  }
  async flush(): Promise<void> {
    if (!this.unsent.length) return;
    const batch = [...this.unsent];
    const ok = await Promise.all(batch.map((n) => this.upload(n).catch(() => false)));
    const done = new Set(batch.filter((_, i) => ok[i]));
    if (!done.size) return;
    this.unsent = this.unsent.filter((n) => !done.has(n));
    writeJson(this.file, this.unsent);
  }
  private async upload(name: string): Promise<boolean> {
    const filePath = this.target.pathOf(name);
    if (!existsSync(filePath)) return true;
    const url = this.target.urlOf(name);
    const signal = this.target.timeoutMs ? AbortSignal.timeout(this.target.timeoutMs) : undefined;
    const head = await fetch(url, { method: "HEAD", signal });
    await head.body?.cancel().catch(() => undefined);
    if (head.ok) return true;
    const put = await fetch(url, { method: "PUT", body: readFileSync(filePath), signal });
    await put.body?.cancel().catch(() => undefined);
    return put.ok;
  }
}
