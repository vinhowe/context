import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compileSvelteComponent } from "./test-fixtures.ts";

const compileClient = (fileName: string): string => compileSvelteComponent(fileName, "client").js;

void describe("board-switcher Svelte 5 reactivity guards", () => {
  void it("BoardSwitcher open $effect gates on wasOpen and untrack-wraps flatRows and onRefreshMetadata", () => {
    const js = compileClient("BoardSwitcher.svelte");
    const refreshIdx = js.indexOf("onRefreshMetadata()");
    assert.notEqual(refreshIdx, -1, "expected onRefreshMetadata() call in compiled output");

    const effectStart = js.lastIndexOf("$.user_effect(", refreshIdx);
    assert.notEqual(effectStart, -1, "expected enclosing $.user_effect for open initializer");
    const effectSlice = js.slice(effectStart, refreshIdx + 120);

    assert.match(effectSlice, /if\s*\(wasOpen\)\s*return;/);
    assert.match(effectSlice, /\$\.untrack\(|untrack\(/);
    const untrackIdx = effectSlice.search(/untrack\(/);
    const flatRowsIdx = effectSlice.indexOf("flatRows");
    assert.ok(flatRowsIdx > untrackIdx, "flatRows must only be read inside untrack() in open $effect");
  });

  void it("BoardSwitcherForms focus $effect keys on formFocusKey and lastFormKey", () => {
    const js = compileClient("BoardSwitcherForms.svelte");
    const focusIdx = js.indexOf("inputEl)?.focus()");
    assert.notEqual(focusIdx, -1, "expected inputEl focus call in compiled output");

    const effectStart = js.lastIndexOf("$.user_effect(", focusIdx);
    assert.notEqual(effectStart, -1, "expected enclosing $.user_effect for form auto-focus");
    const effectSlice = js.slice(effectStart, focusIdx + 40);

    assert.match(effectSlice, /formFocusKey\(/);
    assert.match(effectSlice, /if\s*\(key\s*===\s*lastFormKey\)\s*return;/);
  });

  void it("CommandPalette rawSelectedIndex $derived resets on open/query without tracking searchHits or items", () => {
    const js = compileClient("CommandPalette.svelte");
    const derivedLine = js.split("\n").find((line) => line.includes("let rawSelectedIndex = $.derived("));
    assert.ok(derivedLine, "expected writable $derived for rawSelectedIndex in CommandPalette");

    assert.equal(derivedLine.includes("$$props.open"), true);
    assert.equal(derivedLine.includes("$.get(query)"), true);
    assert.equal(derivedLine.includes("searchHits"), false);
    assert.equal(derivedLine.includes("items"), false);
  });
});
