import assert from "node:assert/strict";
import test from "node:test";
import { computeTooltipPlacement, type TooltipClock, TooltipGroupController } from "@context/ui/tooltip-state";
import { parseShortcutKeys } from "@context/ui/shortcut-keys";

function createFakeClock() {
  let time = 1000;
  let nextHandle = 1;
  const scheduled = new Map<number, { fn: () => void; at: number }>();

  const clock: TooltipClock = {
    now: () => time,
    setTimeout: (fn, ms) => {
      const id = nextHandle++;
      scheduled.set(id, { fn, at: time + ms });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeout: (handle) => {
      scheduled.delete(handle as unknown as number);
    },
  };

  function advance(ms: number): void {
    time += ms;
    for (const [id, task] of [...scheduled.entries()]) {
      if (task.at <= time) {
        scheduled.delete(id);
        task.fn();
      }
    }
  }

  return { clock, advance };
}

void test("cold hover waits openDelayMs before revealing tooltip", () => {
  const { clock, advance } = createFakeClock();
  const group = new TooltipGroupController({ openDelayMs: 180, warmWindowMs: 350, clock });

  group.enter("select");
  assert.equal(group.getActiveId(), null);

  advance(179);
  assert.equal(group.getActiveId(), null);

  advance(1);
  assert.equal(group.getActiveId(), "select");
});

void test("leaving before openDelayMs cancels tooltip cleanly", () => {
  const { clock, advance } = createFakeClock();
  const group = new TooltipGroupController({ openDelayMs: 180, warmWindowMs: 350, clock });

  group.enter("select");
  advance(90);
  group.leave("select");
  advance(200);
  assert.equal(group.getActiveId(), null);
});

void test("gliding to a sibling button switches instantly within warmWindowMs", () => {
  const { clock, advance } = createFakeClock();
  const group = new TooltipGroupController({ openDelayMs: 180, warmWindowMs: 350, clock });

  group.enter("select");
  advance(180);
  assert.equal(group.getActiveId(), "select");

  group.leave("select");
  assert.equal(group.getActiveId(), null);

  advance(100);
  group.enter("hand");
  assert.equal(group.getActiveId(), "hand");
});

void test("hover becomes cold again after warmWindowMs expires", () => {
  const { clock, advance } = createFakeClock();
  const group = new TooltipGroupController({ openDelayMs: 180, warmWindowMs: 350, clock });

  group.enter("select");
  advance(180);
  group.leave("select");
  advance(400);

  group.enter("ink");
  assert.equal(group.getActiveId(), null);
  advance(180);
  assert.equal(group.getActiveId(), "ink");
});

void test("dismiss clears active tooltip and resets warm window", () => {
  const { clock, advance } = createFakeClock();
  const group = new TooltipGroupController({ openDelayMs: 180, warmWindowMs: 350, clock });

  group.openImmediate("undo");
  assert.equal(group.getActiveId(), "undo");

  group.dismiss("undo");
  assert.equal(group.getActiveId(), null);

  group.enter("redo");
  assert.equal(group.getActiveId(), null);
  advance(180);
  assert.equal(group.getActiveId(), "redo");
});

void test("parseShortcutKeys splits Apple modifier symbols and plus chords", () => {
  assert.deepEqual(parseShortcutKeys("V"), ["V"]);
  assert.deepEqual(parseShortcutKeys("⇧S"), ["⇧", "S"]);
  assert.deepEqual(parseShortcutKeys("⇧⌘Z"), ["⇧", "⌘", "Z"]);
  assert.deepEqual(parseShortcutKeys("Ctrl+Shift+Z"), ["Ctrl", "Shift", "Z"]);
});

void test("computeTooltipPlacement centers fixed tooltip above trigger and clamps near viewport edges", () => {
  const centered = computeTooltipPlacement({
    anchor: { left: 400, right: 428, top: 600, bottom: 628, width: 28 },
    tooltipWidth: 100,
    viewportWidth: 1024,
    viewportHeight: 768,
    side: "top",
    align: "center",
  });
  assert.equal(centered.left, 364);
  assert.equal(centered.bottom, 176);
  assert.equal(centered.top, null);
  assert.equal(centered.caretLeft, 50);

  const clampedLeft = computeTooltipPlacement({
    anchor: { left: 10, right: 38, top: 20, bottom: 48, width: 28 },
    tooltipWidth: 120,
    viewportWidth: 400,
    viewportHeight: 768,
    side: "bottom",
    align: "center",
  });
  assert.equal(clampedLeft.left, 8);
  assert.equal(clampedLeft.top, 56);
  assert.equal(clampedLeft.bottom, null);
  assert.equal(clampedLeft.caretLeft, 16);

  const clampedRight = computeTooltipPlacement({
    anchor: { left: 364, right: 392, top: 600, bottom: 628, width: 28 },
    tooltipWidth: 120,
    viewportWidth: 400,
    viewportHeight: 768,
    side: "top",
    align: "center",
  });
  assert.equal(clampedRight.left, 272);
  assert.equal(clampedRight.caretLeft, 106);
  assert.equal(clampedRight.side, "top");
});

void test("computeTooltipPlacement keeps caret locked to trigger center under edge clamping, wide triggers, and vertical flips", () => {
  // Regression: start-aligned trigger near right edge of a narrow sidebar smoothly clamps left and keeps caret on trigger center.
  const narrowStart = computeTooltipPlacement({
    anchor: { left: 190, right: 218, top: 700, bottom: 728, width: 28 },
    tooltipWidth: 148,
    tooltipHeight: 26,
    viewportWidth: 300,
    viewportHeight: 768,
    side: "top",
    align: "start",
  });
  assert.equal(narrowStart.left, 144);
  assert.equal(narrowStart.left + narrowStart.caretLeft, 204);
  assert.equal(narrowStart.side, "top");

  // Wide trigger: caret points to trigger center, not a fixed 14px icon offset.
  const wideTrigger = computeTooltipPlacement({
    anchor: { left: 16, right: 176, top: 700, bottom: 728, width: 160 },
    tooltipWidth: 140,
    tooltipHeight: 26,
    viewportWidth: 300,
    viewportHeight: 768,
    side: "top",
    align: "start",
  });
  assert.equal(wideTrigger.left, 16);
  assert.equal(wideTrigger.left + wideTrigger.caretLeft, 96);

  // Vertical flip: top-clipped tooltip flips to bottom and reports resolved side so caret moves to the top edge.
  const flippedDown = computeTooltipPlacement({
    anchor: { left: 100, right: 128, top: 10, bottom: 38, width: 28 },
    tooltipWidth: 120,
    tooltipHeight: 26,
    viewportWidth: 400,
    viewportHeight: 768,
    side: "top",
    align: "center",
  });
  assert.equal(flippedDown.side, "bottom");
  assert.equal(flippedDown.top, 46);
  assert.equal(flippedDown.bottom, null);

  // Embedded container with non-zero left/top offset clamps within container bounds.
  const embedded = computeTooltipPlacement({
    anchor: { left: 250, right: 278, top: 600, bottom: 628, width: 28 },
    tooltipWidth: 140,
    tooltipHeight: 26,
    viewportLeft: 240,
    viewportTop: 40,
    viewportWidth: 1040,
    viewportHeight: 800,
    windowHeight: 800,
    side: "top",
    align: "center",
  });
  assert.equal(embedded.left, 248);
  assert.equal(embedded.left + embedded.caretLeft, 264);
});
