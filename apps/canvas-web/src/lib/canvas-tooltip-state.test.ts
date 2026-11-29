import assert from "node:assert/strict";
import test from "node:test";
import { type TooltipClock, TooltipGroupController } from "./canvas-tooltip-state.ts";
import { parseShortcutKeys } from "./shortcut-keys.ts";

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
