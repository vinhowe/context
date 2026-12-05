import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bakePendingShots, PendingShotsController } from "./pending-shots.ts";
import type { NormBox, ShotMode } from "./shot-annotate.ts";
import type { ReviewImageInput } from "./transport.ts";

const makeImage = (label: string, ext = "png"): ReviewImageInput => ({
  bytes: new Uint8Array(Buffer.from(label)),
  ext,
});

const boxA: NormBox = { x: 0.1, y: 0.1, w: 0.3, h: 0.2 };
const boxB: NormBox = { x: 0.5, y: 0.4, w: 0.25, h: 0.35 };

void describe("pending-shots multi-attachment state", () => {
  void it("appends screenshots in order without overwriting earlier shots", () => {
    const ctrl = new PendingShotsController();
    assert.equal(ctrl.activeShot, null);

    ctrl.append(makeImage("shot-1"));
    assert.equal(ctrl.count, 1);
    const firstId = ctrl.shots[0]!.id;
    assert.equal(ctrl.activeId, firstId);

    ctrl.append(makeImage("shot-2"), [boxA]);
    assert.equal(ctrl.count, 2);
    const secondId = ctrl.shots[1]!.id;
    assert.equal(ctrl.activeId, secondId);
    assert.deepEqual(ctrl.shots[0]!.boxes, []);
    assert.deepEqual(ctrl.shots[1]!.boxes, [boxA]);

    ctrl.appendMany([makeImage("shot-3"), makeImage("shot-4", "jpg")]);
    assert.equal(ctrl.count, 4);
    assert.equal(ctrl.activeId, ctrl.shots[3]!.id);
    assert.equal(ctrl.shots[3]!.image.ext, "jpg");
  });

  void it("annotates individual shots independently when switching active selection", () => {
    const ctrl = new PendingShotsController();
    ctrl.append(makeImage("first"));
    ctrl.append(makeImage("second"));
    const [firstId, secondId] = ctrl.shots.map((s) => s.id);

    ctrl.select(firstId!);
    assert.equal(ctrl.activeShot?.id, firstId);
    ctrl.setBoxes(firstId!, [boxA]);
    ctrl.setMode(firstId!, "crop");

    ctrl.select(secondId!);
    ctrl.setBoxes(secondId!, [boxB]);
    ctrl.setMode(secondId!, "highlight");

    assert.deepEqual(ctrl.shots[0]!.boxes, [boxA]);
    assert.equal(ctrl.shots[0]!.mode, "crop");
    assert.deepEqual(ctrl.shots[1]!.boxes, [boxB]);
    assert.equal(ctrl.shots[1]!.mode, "highlight");
  });

  void it("removes active and non-active shots with predictable fallback selection", () => {
    const ctrl = new PendingShotsController();
    ctrl.appendMany([makeImage("a"), makeImage("b"), makeImage("c")]);
    const [a, b, c] = ctrl.shots.map((s) => s.id);

    ctrl.select(a!);
    ctrl.remove(c!);
    assert.equal(ctrl.count, 2);
    assert.equal(ctrl.activeId, a);

    ctrl.remove(a!);
    assert.equal(ctrl.count, 1);
    assert.equal(ctrl.activeId, b);

    ctrl.remove(b!);
    assert.equal(ctrl.count, 0);
    assert.equal(ctrl.activeId, null);
    assert.equal(ctrl.activeShot, null);
  });

  void it("supports explicit in-place replacement via beginReplace and cancelReplace", () => {
    const ctrl = new PendingShotsController();
    ctrl.appendMany([makeImage("one"), makeImage("two")]);
    const [firstId, secondId] = ctrl.shots.map((s) => s.id);

    ctrl.setBoxes(firstId!, [boxA]);
    ctrl.setMode(firstId!, "crop");
    ctrl.beginReplace(firstId!);
    assert.equal(ctrl.replaceId, firstId);

    ctrl.cancelReplace();
    assert.equal(ctrl.replaceId, null);

    ctrl.beginReplace(firstId!);
    ctrl.append(makeImage("one-retaken"), [boxB]);
    assert.equal(ctrl.count, 2);
    assert.equal(ctrl.replaceId, null);
    assert.equal(ctrl.activeId, firstId);
    assert.equal(Buffer.from(ctrl.shots[0]!.image.bytes).toString(), "one-retaken");
    assert.deepEqual(ctrl.shots[0]!.boxes, [boxB]);
    assert.equal(ctrl.shots[0]!.mode, "highlight");
    assert.equal(ctrl.shots[1]!.id, secondId);

    ctrl.append(makeImage("three"));
    assert.equal(ctrl.count, 3);
  });

  void it("bakes annotations for every shot in order and preserves videos untouched", async () => {
    const ctrl = new PendingShotsController();
    ctrl.append(makeImage("img-1", "png"), [boxA]);
    ctrl.append({ ...makeImage("vid-1", "webm"), durationMs: 3200 });
    ctrl.append(makeImage("img-2", "jpg"), [boxB]);
    ctrl.setMode(ctrl.shots[2]!.id, "crop");

    const calls: { label: string; boxes: number; mode: ShotMode }[] = [];
    const fakeRender = (
      source: ReviewImageInput,
      boxes: readonly NormBox[],
      mode: ShotMode,
    ): Promise<ReviewImageInput> => {
      const label = Buffer.from(source.bytes).toString();
      calls.push({ label, boxes: boxes.length, mode });
      if (source.ext === "webm" || boxes.length === 0) return Promise.resolve(source);
      return Promise.resolve({ bytes: new Uint8Array(Buffer.from(`${label}:${mode}`)), ext: "png" });
    };

    const baked = await bakePendingShots(ctrl.shots, fakeRender);
    assert.equal(baked.length, 3);
    assert.deepEqual(calls, [
      { label: "img-1", boxes: 1, mode: "highlight" },
      { label: "vid-1", boxes: 0, mode: "highlight" },
      { label: "img-2", boxes: 1, mode: "crop" },
    ]);
    assert.equal(Buffer.from(baked[0]!.bytes).toString(), "img-1:highlight");
    assert.equal(baked[1]!.ext, "webm");
    assert.equal(baked[1]!.durationMs, 3200);
    assert.equal(Buffer.from(baked[2]!.bytes).toString(), "img-2:crop");
  });
});
