import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  encodeKeyMods,
  encodePointerMods,
  isAppleControlClick,
  isApplePlatform,
  isDeepSelectModifierKey,
  MOD_ALT,
  MOD_PRIMARY,
  MOD_SHIFT,
  MOD_STYLUS,
} from "./pointer-modifiers.ts";

const NONE = { metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };

void describe("pointer-modifiers", () => {
  void it("detects Apple vs non-Apple platforms", () => {
    assert.equal(isApplePlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"), true);
    assert.equal(isApplePlatform("Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)"), true);
    assert.equal(isApplePlatform("Mozilla/5.0 (X11; Linux x86_64)"), false);
    assert.equal(isApplePlatform("Mozilla/5.0 (Windows NT 10.0; Win64; x64)"), false);
  });

  void it("maps Cmd (not Ctrl) to MOD_PRIMARY on Apple platforms", () => {
    assert.equal(encodePointerMods({ ...NONE, metaKey: true }, true), MOD_PRIMARY);
    assert.equal(encodePointerMods({ ...NONE, metaKey: true, shiftKey: true }, true), MOD_PRIMARY | MOD_SHIFT);
    assert.equal(encodePointerMods({ ...NONE, ctrlKey: true }, true), 0);
    assert.equal(encodePointerMods({ ...NONE, altKey: true }, true), MOD_ALT);
  });

  void it("maps Ctrl to MOD_PRIMARY on Windows/Linux without breaking Alt or Shift", () => {
    assert.equal(encodePointerMods({ ...NONE, ctrlKey: true }, false), MOD_PRIMARY);
    assert.equal(encodePointerMods({ ...NONE, ctrlKey: true, shiftKey: true }, false), MOD_PRIMARY | MOD_SHIFT);
    assert.equal(encodePointerMods({ ...NONE, altKey: true }, false), MOD_ALT);
    assert.equal(encodePointerMods({ ...NONE, metaKey: true }, false), MOD_PRIMARY);
    assert.equal(encodePointerMods({ ...NONE, pointerType: "pen" }, true), MOD_STYLUS);
    assert.equal(encodePointerMods({ ...NONE, pointerType: "mouse" }, true), 0);
  });

  void it("guards Apple Ctrl+click context-menu presses without blocking non-Apple Ctrl+click", () => {
    assert.equal(isAppleControlClick({ ...NONE, ctrlKey: true, button: 0 }, true), true);
    assert.equal(isAppleControlClick({ ...NONE, ctrlKey: true, metaKey: true, button: 0 }, true), false);
    assert.equal(isAppleControlClick({ ...NONE, ctrlKey: true, button: 2 }, true), false);
    assert.equal(isAppleControlClick({ ...NONE, ctrlKey: true, button: 0 }, false), false);
  });

  void it("identifies deep-select modifier keys and preserves keyboard modifier encoding", () => {
    assert.equal(isDeepSelectModifierKey("Meta", true), true);
    assert.equal(isDeepSelectModifierKey("Control", true), false);
    assert.equal(isDeepSelectModifierKey("Control", false), true);
    assert.equal(isDeepSelectModifierKey("Alt", true), false);
    assert.equal(
      encodeKeyMods({ ...NONE, ctrlKey: true, shiftKey: true, altKey: true }),
      MOD_PRIMARY | MOD_SHIFT | MOD_ALT,
    );
  });
});
