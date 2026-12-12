import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { opticalStrokeWidth, resolveIconPx } from "./lighting.ts";

void describe("resolveIconPx", () => {
  void it("reads numeric and pixel-string size props", () => {
    assert.equal(resolveIconPx(12, undefined), 12);
    assert.equal(resolveIconPx("14", undefined), 14);
    assert.equal(resolveIconPx("10px", undefined), 10);
  });

  void it("reads Tailwind size/width/height utility classes", () => {
    assert.equal(resolveIconPx(undefined, "size-2.5 shrink-0"), 10);
    assert.equal(resolveIconPx(undefined, "size-3 text-warning"), 12);
    assert.equal(resolveIconPx(undefined, "size-3.5"), 14);
    assert.equal(resolveIconPx(undefined, "size-4"), 16);
    assert.equal(resolveIconPx(undefined, "size-[13px]"), 13);
    assert.equal(resolveIconPx(undefined, "w-3 h-3"), 12);
  });

  void it("prefers explicit size prop over class and returns null when unspecified", () => {
    assert.equal(resolveIconPx(11, "size-4"), 11);
    assert.equal(resolveIconPx(undefined, "shrink-0 text-muted-foreground"), null);
  });
});

void describe("opticalStrokeWidth", () => {
  void it("uses canonical weight 2 at 16px and above or when size is unknown", () => {
    assert.equal(opticalStrokeWidth(null), 2);
    assert.equal(opticalStrokeWidth(16), 2);
    assert.equal(opticalStrokeWidth(24), 2);
  });

  void it("smoothly compensates stroke weight below 16px", () => {
    assert.equal(opticalStrokeWidth(14), 2.11);
    assert.equal(opticalStrokeWidth(12), 2.26);
    assert.equal(opticalStrokeWidth(10), 2.44);
    assert.ok(opticalStrokeWidth(10) > opticalStrokeWidth(12));
    assert.ok(opticalStrokeWidth(12) > opticalStrokeWidth(14));
  });
});
