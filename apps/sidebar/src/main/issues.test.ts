import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ReviewSync } from "./issues.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("ReviewSync (offline-first Electron issue & copy store)", () => {
  it("persists pins, image attachments, and copy approvals locally across restarts without a hub", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sidebar-review-"));
    dirs.push(dir);
    const bytes = new Uint8Array(Buffer.from("fake-screenshot"));

    const first = new ReviewSync(dir, null, "photon", "abc1234deadbeef");
    const created = first.createPin({
      app: "sidebar",
      intent: "style",
      note: "Pill overlaps mode line",
      selector: "footer > button",
      text: "docked",
      image: { bytes, ext: "png" },
    });
    expect(created).not.toBeNull();
    expect(created?.attachmentCount).toBe(1);
    expect(created?.commit).toBe("abc1234deadbeef");

    const savedCopy = first.saveCopy({
      id: "sidebar.mode.normal",
      status: "approved",
      template: "Normal",
      app: "sidebar",
    });
    expect(savedCopy).toEqual({ status: "approved", template: "Normal" });

    // Reload from disk (simulating Electron restart on photon while offline).
    const second = new ReviewSync(dir, null, "photon");
    const snap = await second.load();
    expect(snap.pins).toHaveLength(1);
    expect(snap.pins[0]?.note).toBe("Pill overlaps mode line");
    expect(snap.copy["sidebar.mode.normal"]).toEqual({ status: "approved", template: "Normal" });

    const sha = createHash("sha256").update(Buffer.from(bytes)).digest("hex");
    expect(readFileSync(join(dir, "assets", `${sha}.png`)).equals(Buffer.from(bytes))).toBe(true);

    expect(second.dismissPin(created!.id)).toBe(true);
    const afterDismiss = await second.load();
    expect(afterDismiss.pins[0]?.status).toBe("dismissed");
  });
});
