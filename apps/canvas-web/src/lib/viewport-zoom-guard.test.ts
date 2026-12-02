import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { attachViewportZoomGuard, isBrowserZoomShortcut } from "./viewport-zoom-guard.ts";

function makeEvent(type: string, extra: Record<string, unknown> = {}): Event & { prevented: boolean } {
  const ev = new Event(type, { cancelable: true }) as Event & { prevented: boolean };
  Object.assign(ev, extra);
  return ev;
}

void describe("viewport-zoom-guard", () => {
  void it("classifies Cmd/Ctrl +/-/0 zoom shortcuts while ignoring plain keys and Alt chords", () => {
    assert.equal(
      isBrowserZoomShortcut({ ctrlKey: true, metaKey: false, altKey: false, code: "Equal", key: "=" }),
      true,
    );
    assert.equal(
      isBrowserZoomShortcut({ ctrlKey: false, metaKey: true, altKey: false, code: "Minus", key: "-" }),
      true,
    );
    assert.equal(
      isBrowserZoomShortcut({ ctrlKey: false, metaKey: true, altKey: false, code: "Digit0", key: "0" }),
      true,
    );
    assert.equal(
      isBrowserZoomShortcut({ ctrlKey: true, metaKey: false, altKey: false, code: "NumpadAdd", key: "+" }),
      true,
    );
    assert.equal(
      isBrowserZoomShortcut({ ctrlKey: true, metaKey: false, altKey: false, code: "BracketRight", key: "+" }),
      true,
    );
    assert.equal(
      isBrowserZoomShortcut({ ctrlKey: false, metaKey: false, altKey: false, code: "Equal", key: "=" }),
      false,
    );
    assert.equal(
      isBrowserZoomShortcut({ ctrlKey: true, metaKey: false, altKey: true, code: "Equal", key: "=" }),
      false,
    );
    assert.equal(
      isBrowserZoomShortcut({ ctrlKey: false, metaKey: true, altKey: false, code: "KeyK", key: "k" }),
      false,
    );
  });

  void it("blocks pinch wheel, Safari gesture*, multi-touch move, and zoom keys only while active", () => {
    const win = new EventTarget();
    const doc = new EventTarget();
    let active = true;
    const dispose = attachViewportZoomGuard({ win, doc, isActive: () => active });

    const pinchWheel = makeEvent("wheel", { ctrlKey: true, metaKey: false });
    win.dispatchEvent(pinchWheel);
    assert.equal(pinchWheel.defaultPrevented, true);

    const scrollWheel = makeEvent("wheel", { ctrlKey: false, metaKey: false });
    win.dispatchEvent(scrollWheel);
    assert.equal(scrollWheel.defaultPrevented, false);

    for (const type of ["gesturestart", "gesturechange", "gestureend"]) {
      const ev = makeEvent(type);
      doc.dispatchEvent(ev);
      assert.equal(ev.defaultPrevented, true, `${type} must be prevented for Safari/iOS`);
    }

    const twoFingerMove = makeEvent("touchmove", { touches: [{}, {}] });
    doc.dispatchEvent(twoFingerMove);
    assert.equal(twoFingerMove.defaultPrevented, true);

    const oneFingerMove = makeEvent("touchmove", { touches: [{}] });
    doc.dispatchEvent(oneFingerMove);
    assert.equal(oneFingerMove.defaultPrevented, false);

    const zoomKey = makeEvent("keydown", { ctrlKey: false, metaKey: true, altKey: false, code: "Equal", key: "=" });
    win.dispatchEvent(zoomKey);
    assert.equal(zoomKey.defaultPrevented, true);

    // Inactive tab should not intercept host events.
    active = false;
    const inactiveWheel = makeEvent("wheel", { ctrlKey: true, metaKey: false });
    win.dispatchEvent(inactiveWheel);
    assert.equal(inactiveWheel.defaultPrevented, false);

    // Cleanup detaches all listeners.
    active = true;
    dispose();
    const afterDispose = makeEvent("gesturestart");
    doc.dispatchEvent(afterDispose);
    assert.equal(afterDispose.defaultPrevented, false);
  });

  void it("wires iOS double-tap/input CSS rules and attaches guard after input.attach()", () => {
    const css = readFileSync(resolve(import.meta.dirname, "../app.css"), "utf8");
    assert.match(css, /touch-action:\s*manipulation/);
    assert.match(css, /@media\s*\(pointer:\s*coarse\)/);
    assert.match(css, /font-size:\s*max\(16px,\s*1em\)/);

    const runtime = readFileSync(resolve(import.meta.dirname, "./canvas-runtime.ts"), "utf8");
    const attachIdx = runtime.indexOf("input.attach()");
    const guardIdx = runtime.indexOf("attachViewportZoomGuard(");
    assert.ok(attachIdx > 0 && guardIdx > attachIdx, "viewport zoom guard must attach after input.attach()");
  });
});
