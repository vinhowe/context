// The asset store: pictures kept by their content, `<sha256>.<ext>`, in the data folder's assets. A
// screenshot (capture.ts) or a picture pasted or dropped into an editor (imagepaste.ts) lands here
// and goes to the hub at once (those it couldn't send yet are kept in `unsent.json` and tried
// again); one from another device comes from the hub the first time it's shown (asset://).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { nativeImage } from "electron";
import { ASSET_NAME, assetName } from "@context/hub/protocol";
import type { Attachment } from "$shared/model";
import { AssetUploadQueue, sha256 } from "./asset-queue.js";
import { writeAtomic } from "./files.js";

/** The most a picture pasted may be (bytes). */
export const MAX_ASSET = 25 * 1024 * 1024;
const RETRY_MS = 60_000;

export class Assets {
  private readonly queue: AssetUploadQueue | null;

  /** `hub`: its HTTP side ("http://neutron:9330"), or null (a test's own data: nothing leaves). */
  constructor(
    readonly dir: string,
    private readonly hub: string | null,
  ) {
    this.queue = hub
      ? new AssetUploadQueue(join(dir, "unsent.json"), ASSET_NAME, {
          pathOf: (n) => this.path(n),
          urlOf: (n) => `${hub}/assets/${n}`,
        })
      : null;
    if (this.queue) {
      setInterval(() => void this.queue?.flush(), RETRY_MS).unref();
      void this.queue.flush();
    }
  }

  path(name: string): string {
    return join(this.dir, name);
  }

  store(buf: Buffer, ext = "png"): Attachment {
    const sha = sha256(buf);
    const name = assetName({ sha, ext });
    if (!existsSync(this.path(name))) writeAtomic(this.path(name), buf);
    this.queue?.enqueue(name);
    void this.queue?.flush();
    const { width, height } = nativeImage.createFromBuffer(buf).getSize();
    return { kind: "image", sha, ext, ...(width ? { width } : {}), ...(height ? { height } : {}) };
  }

  /** A picture's bytes, from here or else the hub (kept here once it checks against its name). */
  async fetch(name: string): Promise<Buffer | null> {
    if (existsSync(this.path(name))) return readFileSync(this.path(name));
    if (!this.hub) return null;
    const res = await fetch(`${this.hub}/assets/${name}`).catch(() => null);
    if (!res?.ok) return null;
    const bytes = Buffer.from(await res.arrayBuffer());
    if (sha256(bytes) !== name.split(".")[0]) return null;
    writeAtomic(this.path(name), bytes);
    return bytes;
  }
}

/** The hub's HTTP side, from its websocket ("ws://neutron:9330/sync" → "http://neutron:9330"). */
export const httpOf = (ws: string): string => ws.replace(/^ws/, "http").replace(/\/sync$/, "");
