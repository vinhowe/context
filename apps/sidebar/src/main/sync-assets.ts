// Pictures travel with the events that use them (a screenshot's entry, or text that names one):
// up before this device's events are pushed, down before another device's events are taken in.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { assetName } from "@note-agent/hub/protocol";
import { imagesIn } from "$shared/imagerefs";
import type { Attachment, Ev } from "$shared/model";
import { writeAtomic } from "./files.js";

/** The pictures an event brings: a new entry's attached ones, and those its text names (pasted
 *  into it: imagerefs.ts), an edit's too. */
export function attachmentsOf(e: Ev): Attachment[] {
  if (e.type === "create") {
    const named = imagesIn(e.data.text).filter((a) => !e.data.attachments?.some((b) => b.sha === a.sha));
    return [...(e.data.attachments ?? []), ...named];
  }
  return e.type === "edit" ? imagesIn(e.data.text) : [];
}

/** Upload one asset unless the hub has it. Throws when the hub refuses it. */
export async function uploadAsset(http: string, dir: string, a: Attachment): Promise<void> {
  const name = assetName(a);
  const path = join(dir, name);
  if (!existsSync(path)) return;
  const head = await fetch(`${http}/assets/${name}`, { method: "HEAD" });
  if (head.ok) return;
  const res = await fetch(`${http}/assets/${name}`, { method: "PUT", body: readFileSync(path) });
  if (!res.ok) throw new Error(`${name}: ${String(res.status)}`);
}

/** Download one asset unless it's here. Throws when it can't be had intact. */
export async function downloadAsset(http: string, dir: string, a: Attachment): Promise<void> {
  const name = assetName(a);
  const path = join(dir, name);
  if (existsSync(path)) return;
  const res = await fetch(`${http}/assets/${name}`);
  if (!res.ok) throw new Error(`${name}: ${String(res.status)}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (createHash("sha256").update(bytes).digest("hex") !== a.sha) throw new Error(`${name}: hash mismatch`);
  writeAtomic(path, bytes);
}
