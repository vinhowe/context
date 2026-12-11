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
    expect(created?.attachments).toHaveLength(1);
    expect(created?.context?.commit).toBe("abc1234deadbeef");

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
    expect(snap.pins[0]?.title).toBe("Pill overlaps mode line");
    expect(snap.copy?.["sidebar.mode.normal"]).toEqual({ status: "approved", template: "Normal" });

    const sha = createHash("sha256").update(Buffer.from(bytes)).digest("hex");
    expect(readFileSync(join(dir, "assets", `${sha}.png`)).equals(Buffer.from(bytes))).toBe(true);

    expect(second.dismissPin(created!.id)).toBe(true);
    const afterDismiss = await second.load();
    expect(afterDismiss.pins[0]?.status).toBe("dismissed");
  });

  it("persists multiple image attachments on a single pin atomically", () => {
    const dir = mkdtempSync(join(tmpdir(), "sidebar-review-multi-"));
    dirs.push(dir);
    const firstImg = new Uint8Array(Buffer.from("screenshot-one"));
    const secondImg = new Uint8Array(Buffer.from("screenshot-two"));

    const sync = new ReviewSync(dir, null, "photon");
    const created = sync.createPin({
      app: "agents",
      intent: "note",
      note: "Compare two screenshots",
      images: [
        { bytes: firstImg, ext: "png", caption: "shot 1" },
        { bytes: secondImg, ext: "jpg", caption: "shot 2" },
      ],
    });

    expect(created).not.toBeNull();
    expect(created?.attachments).toHaveLength(2);

    const sha1 = createHash("sha256").update(Buffer.from(firstImg)).digest("hex");
    const sha2 = createHash("sha256").update(Buffer.from(secondImg)).digest("hex");
    expect(readFileSync(join(dir, "assets", `${sha1}.png`)).equals(Buffer.from(firstImg))).toBe(true);
    expect(readFileSync(join(dir, "assets", `${sha2}.jpg`)).equals(Buffer.from(secondImg))).toBe(true);
  });

  it("propagates branch, commit, and dirty build metadata into load() and created pins", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sidebar-review-meta-"));
    dirs.push(dir);
    const sync = new ReviewSync(dir, null, "photon", {
      commit: "deadbeef1234567",
      branch: "fix/build-pill",
      dirty: true,
    });
    const loaded = await sync.load();
    expect(loaded.branch).toBe("fix/build-pill");
    expect(loaded.commit).toBe("deadbeef1234567");
    expect(loaded.dirty).toBe(true);

    const pin = sync.createPin({ app: "sidebar", intent: "note", note: "Check branch tag" });
    expect(pin?.context?.branch).toBe("fix/build-pill");
    expect(pin?.context?.commit).toBe("deadbeef1234567");
  });
});
