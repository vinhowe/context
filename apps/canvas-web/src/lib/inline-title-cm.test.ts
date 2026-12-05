import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { EditorState } from "@codemirror/state";
import { compile } from "svelte/compiler";
import {
  classifyInlineVimKey,
  createInlineTitleExtensions,
  singleLineFilter,
  stripInlineNewlines,
} from "./inline-title-cm.ts";

const COMPONENTS_DIR = join(dirname(fileURLToPath(import.meta.url)), "components");

void describe("single-line CodeMirror 6 inline title editor", () => {
  void it("strips CR/LF from single-line pastes and edits via singleLineFilter while keeping caret aligned", () => {
    assert.equal(stripInlineNewlines("hello\r\nworld\n!"), "helloworld!");

    let state = EditorState.create({
      doc: "docs.nytimes.com",
      selection: { anchor: 4 },
      extensions: [singleLineFilter],
    });
    // Single-line edit passes through unchanged.
    state = state.update({ changes: { from: 4, to: 4, insert: "-v2" }, selection: { anchor: 7 } }).state;
    assert.equal(state.doc.toString(), "docs-v2.nytimes.com");
    assert.equal(state.doc.lines, 1);

    // Multi-line paste strips newlines and places caret at end of pasted content.
    state = state.update({ changes: { from: 0, to: state.doc.length, insert: "Line 1\r\nLine 2\nLine 3" } }).state;
    assert.equal(state.doc.toString(), "Line 1Line 2Line 3");
    assert.equal(state.doc.lines, 1);
    assert.equal(state.selection.main.head, "Line 1Line 2Line 3".length);

    // Inserting a bare newline (e.g. Vim `o` / `O`) is neutralized cleanly.
    state = state.update({ changes: { from: 6, to: 6, insert: "\n" }, selection: { anchor: 6 } }).state;
    assert.equal(state.doc.toString(), "Line 1Line 2Line 3");
    assert.equal(state.doc.lines, 1);
  });

  void it("classifies Enter commit and two-stage Escape / Ctrl-[ cancel semantics cleanly", () => {
    // Enter commits in both insert (sub-mode active) and normal (sub-mode inactive) modes.
    assert.equal(classifyInlineVimKey({ key: "Enter" }, true), "commit");
    assert.equal(classifyInlineVimKey({ key: "Enter" }, false), "commit");
    assert.equal(classifyInlineVimKey({ key: "Enter", shiftKey: true }, false), "pass");
    assert.equal(classifyInlineVimKey({ key: "Enter", isComposing: true }, true), "pass");

    // Escape and Ctrl-[ pass through to @replit/codemirror-vim when in insert/visual/pending sub-mode.
    assert.equal(classifyInlineVimKey({ key: "Escape" }, true), "pass");
    assert.equal(classifyInlineVimKey({ key: "[", ctrlKey: true }, true), "pass");

    // Clean normal mode Escape and Ctrl-[ cancel editing.
    assert.equal(classifyInlineVimKey({ key: "Escape" }, false), "cancel");
    assert.equal(classifyInlineVimKey({ key: "[", ctrlKey: true }, false), "cancel");

    // Ordinary keys and IME compositions pass through.
    assert.equal(classifyInlineVimKey({ key: "w" }, false), "pass");
    assert.equal(classifyInlineVimKey({ key: "Escape", isComposing: true }, false), "pass");
  });

  void it("builds a valid CM6 EditorState with @replit/codemirror-vim and placeholder wiring", () => {
    const state = EditorState.create({
      doc: "Section Title",
      extensions: createInlineTitleExtensions({
        placeholder: "Add label",
        onCommit: () => undefined,
        onCancel: () => undefined,
      }),
    });
    const next = state.update({ changes: { from: 0, to: state.doc.length, insert: "Alpha\nBeta" } }).state;
    assert.equal(next.doc.toString(), "AlphaBeta");
    assert.equal(next.doc.lines, 1);
  });

  void it("compiles InlineTitleInput with CM6 Vim mode, plain input fallback, and focus-scope blur guard", () => {
    const filename = join(COMPONENTS_DIR, "InlineTitleInput.svelte");
    const source = readFileSync(filename, "utf8");
    const client = compile(source, { filename, generate: "client", dev: false });
    assert.ok(client.js.code.length > 0);
    assert.match(source, /isCoarsePrimaryPointer/);
    assert.match(source, /mountInlineVimEditor/);
    assert.match(source, /isFocusWithinEditorScope/);
    assert.match(source, /onfocusout=\{handleFocusOut\}/);
    assert.equal(source.includes("$effect"), false, "InlineTitleInput should use Svelte actions rather than $effect");
  });
});
