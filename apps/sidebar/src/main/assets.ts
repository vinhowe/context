// The asset store: pictures kept by their content, `<sha256>.<ext>`, in the data folder's assets. A
// screenshot (capture.ts) or a picture pasted or dropped into an editor (imagepaste.ts) lands here
// and goes to the hub at once (those it couldn't send yet are kept in `unsent.json` and tried
// again); one from another device comes from the hub the first time it's shown (asset://).
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { nativeImage } from "electron";
import { ASSET_NAME, assetName } from "@note-agent/hub/protocol";
import type { Attachment } from "$shared/model";
import { writeAtomic } from "./files.js";

/** The most a picture pasted may be (bytes). */
export const MAX_ASSET = 25 * 1024 * 1024;
const RETRY_MS = 60_000;

const readNames = (file: string): string[] => {
  try {
    const v: unknown = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(v) ? v.filter((n): n is string => typeof n === "string" && ASSET_NAME.test(n)) : [];
  } catch {
    return [];
  }
};

export class Assets {
  private unsent: string[];
  private readonly unsentFile: string;

  /** `hub`: its HTTP side ("http://neutron:9330"), or null (a test's own data: nothing leaves). */
  constructor(
    readonly dir: string,
    private readonly hub: string | null,
  ) {
    this.unsentFile = join(dir, "unsent.json");
    this.unsent = readNames(this.unsentFile);
    if (hub) setInterval(() => void this.sendAll(), RETRY_MS).unref();
    void this.sendAll();
  }

  path(name: string): string {
    return join(this.dir, name);
  }

  store(buf: Buffer, ext = "png"): Attachment {
    const sha = createHash("sha256").update(buf).digest("hex");
    const name = assetName({ sha, ext });
    if (!existsSync(this.path(name))) writeAtomic(this.path(name), buf);
    if (this.hub && !this.unsent.includes(name)) this.unsent.push(name);
    void this.sendAll();
    const { width, height } = nativeImage.createFromBuffer(buf).getSize();
    return { kind: "image", sha, ext, ...(width ? { width } : {}), ...(height ? { height } : {}) };
  }

  /** Every picture not at the hub yet, sent (those it can't take now wait for the next try). */
  private async sendAll(): Promise<void> {
    if (!this.hub || !this.unsent.length) return;
    const sent = await Promise.all(this.unsent.map((n) => this.send(n).catch(() => false)));
    this.unsent = this.unsent.filter((_, i) => !sent[i]);
    writeAtomic(this.unsentFile, JSON.stringify(this.unsent));
  }

  private async send(name: string): Promise<boolean> {
    if (!existsSync(this.path(name))) return true; // (nothing to send)
    const at = `${this.hub ?? ""}/assets/${name}`;
    if ((await fetch(at, { method: "HEAD" })).ok) return true;
    return (await fetch(at, { method: "PUT", body: readFileSync(this.path(name)) })).ok;
  }

  /** A picture's bytes, from here or else the hub (kept here once it checks against its name). */
  async fetch(name: string): Promise<Buffer | null> {
    if (existsSync(this.path(name))) return readFileSync(this.path(name));
    if (!this.hub) return null;
    const res = await fetch(`${this.hub}/assets/${name}`).catch(() => null);
    if (!res?.ok) return null;
    const bytes = Buffer.from(await res.arrayBuffer());
    if (createHash("sha256").update(bytes).digest("hex") !== name.split(".")[0]) return null;
    writeAtomic(this.path(name), bytes);
    return bytes;
  }
}

/** The hub's HTTP side, from its websocket ("ws://neutron:9330/sync" → "http://neutron:9330"). */
export const httpOf = (ws: string): string => ws.replace(/^ws/, "http").replace(/\/sync$/, "");
