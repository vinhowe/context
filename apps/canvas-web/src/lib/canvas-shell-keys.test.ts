import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { encodeKeyMods, MOD_PRIMARY, MOD_SHIFT, shouldIgnoreKeyDown } from "./pointer-modifiers.ts";

void describe("canvas shell key coordination", () => {
  void it('blocks canvas keys when an Agents shell overlay ([data-key-scope="overlay"]) is open', () => {
    const inputSource = readFileSync(resolve(import.meta.dirname, "./input.ts"), "utf8");
    assert.match(
      inputSource,
      /\[data-key-scope="overlay"\]/,
      "CanvasInputController must block keys while Help/Picker is open",
    );
    assert.match(
      inputSource,
      /this\.isKeyBlocked\(\)\s*\|\|\s*\(e\.defaultPrevented\s*&&\s*!isBrowserZoomShortcut\(e\)\)/,
    );
  });

  void it("gates PerfHud Alt+Shift+P shortcut on active canvas visibility", () => {
    const perfHud = readFileSync(resolve(import.meta.dirname, "./components/PerfHud.svelte"), "utf8");
    const chrome = readFileSync(resolve(import.meta.dirname, "./components/CanvasChrome.svelte"), "utf8");
    assert.match(perfHud, /if\s*\(\s*!active\s*\|\|\s*!e\.altKey\s*\|\|\s*!e\.shiftKey/);
    assert.match(chrome, /<PerfHud[\s\S]*active=\{session\.active\}/);
  });

  void it("separates RAF visibility from keyboard focus so unfocused split panes still render and hover-pan", () => {
    const runtime = readFileSync(resolve(import.meta.dirname, "./canvas-runtime.ts"), "utf8");
    const session = readFileSync(resolve(import.meta.dirname, "./canvas-session.svelte.ts"), "utf8");
    assert.match(runtime, /createCanvasRafLoop\(\{[\s\S]*isVisible:\s*\(\)\s*=>\s*session\.visible/);
    assert.match(runtime, /buildInputController[\s\S]*isActive:\s*\(\)\s*=>\s*s\.active/);
    assert.match(session, /liveWidgetsYielded\s*=\s*\$derived\(\s*!this\.visible/);
  });

  void it("keeps Mod+G, Mod+Shift+G, and bare tool keys eligible for canvas input outside typing targets", () => {
    const makeKey = (init: Partial<KeyboardEvent>): KeyboardEvent =>
      ({
        key: "",
        code: "",
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        repeat: false,
        target: null,
        ...init,
      }) as KeyboardEvent;

    const groupEv = makeKey({ key: "g", code: "KeyG", metaKey: true });
    assert.equal(encodeKeyMods(groupEv), MOD_PRIMARY);
    assert.equal(shouldIgnoreKeyDown(groupEv, encodeKeyMods(groupEv)), false);

    const ungroupEv = makeKey({ key: "G", code: "KeyG", metaKey: true, shiftKey: true });
    assert.equal(encodeKeyMods(ungroupEv), MOD_PRIMARY | MOD_SHIFT);
    assert.equal(shouldIgnoreKeyDown(ungroupEv, encodeKeyMods(ungroupEv)), false);

    const toolEv = makeKey({ key: "v", code: "KeyV" });
    assert.equal(shouldIgnoreKeyDown(toolEv, encodeKeyMods(toolEv)), false);
  });
});
