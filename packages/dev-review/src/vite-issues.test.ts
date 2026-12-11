import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { IssueStore, type IssueAttachment } from "@context/issues";
import { appendPinToStore } from "./vite-issues.ts";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

void describe("vite-issues multi-attachment persistence", () => {
  void it("stores and attaches all submitted images and clips in order", () => {
    const dir = mkdtempSync(join(tmpdir(), "dev-review-vite-"));
    dirs.push(dir);
    const store = new IssueStore(dir);

    const shot1 = Buffer.from("png-shot-one");
    const shot2 = Buffer.from("png-shot-two");
    const clip = Buffer.from("webm-clip-three");

    const pin = appendPinToStore(store, {
      app: "canvas",
      intent: "note",
      note: "Multi-screenshot layout comparison",
      images: [
        { base64: shot1.toString("base64"), ext: "png", caption: "before" },
        { base64: shot2.toString("base64"), ext: "png", caption: "after" },
        { base64: clip.toString("base64"), ext: "webm" },
      ],
    });

    assert.ok(pin);
    assert.equal(pin.attachments.length, 3);
    const issue = store.project().get(pin.id);
    if (!issue) throw new Error("expected created issue");
    assert.equal(issue.attachments.length, 3);
    assert.equal(issue.attachments[0]?.caption, "before");
    assert.equal(issue.attachments[1]?.caption, "after");
    assert.equal(issue.attachments[2]?.ext, "webm");

    for (const [idx, buf] of [shot1, shot2, clip].entries()) {
      const att: IssueAttachment | undefined = issue.attachments[idx];
      if (!att) throw new Error(`missing attachment ${String(idx)}`);
      const expectedSha = createHash("sha256").update(buf).digest("hex");
      assert.equal(att.sha, expectedSha);
      assert.ok(readFileSync(store.assets.path(`${att.sha}.${att.ext}`)).equals(buf));
    }
  });

  void it("remains backwards-compatible with legacy single image payloads", () => {
    const dir = mkdtempSync(join(tmpdir(), "dev-review-vite-"));
    dirs.push(dir);
    const store = new IssueStore(dir);
    const img = Buffer.from("legacy-single-shot");

    const pin = appendPinToStore(store, {
      app: "agents",
      intent: "style",
      note: "Legacy single shot",
      image: { base64: img.toString("base64"), ext: "png" },
    });

    assert.ok(pin);
    assert.equal(pin.attachments.length, 1);
    const issue = store.project().get(pin.id);
    assert.equal(issue?.attachments.length, 1);
  });

  void it("stores optional body (e.g. [perf] telemetry) on issue.body without polluting issue.title", () => {
    const dir = mkdtempSync(join(tmpdir(), "dev-review-vite-"));
    dirs.push(dir);
    const store = new IssueStore(dir);

    const pin = appendPinToStore(store, {
      app: "canvas",
      intent: "note",
      note: "Zoom stutters over big photo",
      body: "[perf] 120Hz | hitch 4.2ms/s | p95 9.8ms",
    });

    assert.ok(pin);
    const issue = store.project().get(pin.id);
    if (!issue) throw new Error("expected created issue");
    assert.equal(issue.title, "Zoom stutters over big photo");
    assert.equal(issue.body, "[perf] 120Hz | hitch 4.2ms/s | p95 9.8ms");
  });
});
