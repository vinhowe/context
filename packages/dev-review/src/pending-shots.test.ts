import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  activePendingShot,
  appendPendingShot,
  appendPendingShots,
  bakePendingShots,
  beginReplaceShot,
  cancelReplaceShot,
  createPendingShotsState,
  removePendingShot,
  selectPendingShot,
  updatePendingShot,
} from "./pending-shots.ts";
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
    let state = createPendingShotsState();
    assert.equal(activePendingShot(state), null);

    state = appendPendingShot(state, makeImage("shot-1"));
    assert.equal(state.shots.length, 1);
    const firstId = state.shots[0]!.id;
    assert.equal(state.activeId, firstId);

    state = appendPendingShot(state, makeImage("shot-2"), [boxA]);
    assert.equal(state.shots.length, 2);
    const secondId = state.shots[1]!.id;
    assert.equal(state.activeId, secondId);
    assert.deepEqual(state.shots[0]!.boxes, []);
    assert.deepEqual(state.shots[1]!.boxes, [boxA]);

    state = appendPendingShots(state, [makeImage("shot-3"), makeImage("shot-4", "jpg")]);
    assert.equal(state.shots.length, 4);
    assert.equal(state.activeId, state.shots[3]!.id);
    assert.equal(state.shots[3]!.image.ext, "jpg");
  });

  void it("annotates individual shots independently when switching active selection", () => {
    let state = createPendingShotsState();
    state = appendPendingShot(state, makeImage("first"));
    state = appendPendingShot(state, makeImage("second"));
    const firstId = state.shots[0]!.id;
    const secondId = state.shots[1]!.id;

    state = selectPendingShot(state, firstId);
    assert.equal(activePendingShot(state)?.id, firstId);
    state = updatePendingShot(state, firstId, { boxes: [boxA], mode: "crop" });

    state = selectPendingShot(state, secondId);
    state = updatePendingShot(state, secondId, { boxes: [boxB], mode: "highlight" });

    assert.deepEqual(state.shots[0]!.boxes, [boxA]);
    assert.equal(state.shots[0]!.mode, "crop");
    assert.deepEqual(state.shots[1]!.boxes, [boxB]);
    assert.equal(state.shots[1]!.mode, "highlight");
  });

  void it("removes active and non-active shots with predictable fallback selection", () => {
    let state = createPendingShotsState();
    state = appendPendingShots(state, [makeImage("a"), makeImage("b"), makeImage("c")]);
    const [a, b, c] = state.shots.map((s) => s.id);

    // Removing non-active shot keeps current active shot selected
    state = selectPendingShot(state, a!);
    state = removePendingShot(state, c!);
    assert.equal(state.shots.length, 2);
    assert.equal(state.activeId, a);

    // Removing first active shot promotes the next shot
    state = removePendingShot(state, a!);
    assert.equal(state.shots.length, 1);
    assert.equal(state.activeId, b);

    // Removing last remaining shot clears activeId
    state = removePendingShot(state, b!);
    assert.equal(state.shots.length, 0);
    assert.equal(state.activeId, null);
    assert.equal(activePendingShot(state), null);
  });

  void it("supports explicit in-place replacement via beginReplaceShot and cancelReplaceShot", () => {
    let state = createPendingShotsState();
    state = appendPendingShots(state, [makeImage("one"), makeImage("two")]);
    const firstId = state.shots[0]!.id;
    const secondId = state.shots[1]!.id;

    state = updatePendingShot(state, firstId, { boxes: [boxA], mode: "crop" });
    state = beginReplaceShot(state, firstId);
    assert.equal(state.replaceId, firstId);

    // Cancelling replace leaves subsequent captures appending normally
    state = cancelReplaceShot(state);
    assert.equal(state.replaceId, null);

    // Starting replace again replaces slot #1 in place and resets replaceId
    state = beginReplaceShot(state, firstId);
    state = appendPendingShot(state, makeImage("one-retaken"), [boxB]);
    assert.equal(state.shots.length, 2);
    assert.equal(state.replaceId, null);
    assert.equal(state.activeId, firstId);
    assert.equal(Buffer.from(state.shots[0]!.image.bytes).toString(), "one-retaken");
    assert.deepEqual(state.shots[0]!.boxes, [boxB]);
    assert.equal(state.shots[0]!.mode, "highlight");
    assert.equal(state.shots[1]!.id, secondId);

    // Subsequent append adds shot #3 instead of overwriting
    state = appendPendingShot(state, makeImage("three"));
    assert.equal(state.shots.length, 3);
  });

  void it("bakes annotations for every shot in order and preserves videos untouched", async () => {
    let state = createPendingShotsState();
    state = appendPendingShot(state, makeImage("img-1", "png"), [boxA]);
    state = appendPendingShot(state, { ...makeImage("vid-1", "webm"), durationMs: 3200 });
    state = appendPendingShot(state, makeImage("img-2", "jpg"), [boxB]);
    state = updatePendingShot(state, state.shots[2]!.id, { mode: "crop" });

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

    const baked = await bakePendingShots(state.shots, fakeRender);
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
