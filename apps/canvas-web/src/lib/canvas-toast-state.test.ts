import assert from "node:assert/strict";
import test from "node:test";
import {
  type ActiveCanvasToast,
  CanvasToastController,
  DEFAULT_TOAST_DURATION_MS,
  type ToastClock,
} from "./canvas-toast-state.ts";

function createFakeClock() {
  let time = 0;
  let nextHandle = 1;
  const scheduled = new Map<number, { fn: () => void; at: number }>();

  const clock: ToastClock = {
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

  return { clock, advance, pendingCount: () => scheduled.size };
}

void test("auto-dismisses single toast after default 2.0s duration", () => {
  const { clock, advance, pendingCount } = createFakeClock();
  const ctrl = new CanvasToastController({ clock });
  const observed: (ActiveCanvasToast | null)[] = [];
  const unsub = ctrl.subscribe((t) => observed.push(t));

  const first = ctrl.show({ copy_id: "toast.vim_mode", variant: "on", fallback: "Vim mode on" });
  assert.equal(ctrl.getActive()?.id, first.id);
  assert.equal(ctrl.getActive()?.copy_id, "toast.vim_mode");
  assert.equal(ctrl.getActive()?.variant, "on");
  assert.equal(ctrl.getActive()?.tone, "neutral");
  assert.equal(pendingCount(), 1);

  advance(DEFAULT_TOAST_DURATION_MS - 1);
  assert.equal(ctrl.getActive()?.id, first.id);

  advance(1);
  assert.equal(ctrl.getActive(), null);
  assert.equal(pendingCount(), 0);
  assert.equal(observed.length, 3);
  unsub();
});

void test("new toast immediately replaces previous toast and cancels prior timer cleanly", () => {
  const { clock, advance, pendingCount } = createFakeClock();
  const ctrl = new CanvasToastController({ durationMs: 2_000, clock });

  const first = ctrl.show({ copy_id: "toast.copied", fallback: "Copied" });
  advance(1_500);
  assert.equal(ctrl.getActive()?.id, first.id);

  const second = ctrl.show({
    copy_id: "action.reason_locked",
    fallback: "Selection is locked",
    tone: "blocked",
  });
  assert.notEqual(second.id, first.id);
  assert.equal(ctrl.getActive()?.copy_id, "action.reason_locked");
  assert.equal(ctrl.getActive()?.tone, "blocked");
  assert.equal(pendingCount(), 1);

  // Old 2000ms mark (500ms later) must NOT dismiss the replacement toast
  advance(600);
  assert.equal(ctrl.getActive()?.id, second.id);

  // New timer expires at 2000ms after second toast
  advance(1_400);
  assert.equal(ctrl.getActive(), null);
  assert.equal(pendingCount(), 0);
});

void test("dismiss by matching id or wildcard clears active toast and pending timer", () => {
  const { clock, advance, pendingCount } = createFakeClock();
  const ctrl = new CanvasToastController({ durationMs: 2_000, clock });

  const first = ctrl.show({ copy_id: "toast.copied", fallback: "Copied" });
  // Stale id does nothing
  ctrl.dismiss(first.id + 99);
  assert.equal(ctrl.getActive()?.id, first.id);

  ctrl.dismiss(first.id);
  assert.equal(ctrl.getActive(), null);
  assert.equal(pendingCount(), 0);

  ctrl.show({ copy_id: "toast.trace_exported", fallback: "Flight trace exported" });
  ctrl.dismiss();
  assert.equal(ctrl.getActive(), null);
  advance(5_000);
  assert.equal(ctrl.getActive(), null);
});
