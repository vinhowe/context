import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { copy, copyText, draftAt, isCopy, plain, resolveCopyRef, variant, type CopyEntryLookup } from "./copy-ref.ts";
import type { CopyEntry } from "@context/issues/core";

const entries: Record<string, CopyEntry> = {
  "sample.approved": { status: "approved", template: "Archived {title}" },
  "sample.draft": { status: "draft", template: "Add {path}" },
  "sample.variants": { status: "approved", variants: { streaming: "Thinking...", idle: "Idle" } },
};

const store: CopyEntryLookup = {
  entry: (id) => entries[id],
};

void describe("copy-ref helpers", () => {
  void it("builds CopyRef values and checks identity via isCopy", () => {
    const ref = copy("sample.approved", { title: "Notes" });
    assert.deepEqual(ref, { copy: "sample.approved", params: { title: "Notes" } });
    assert.equal(isCopy(ref, "sample.approved"), true);
    assert.equal(isCopy(ref, "sample.draft"), false);
    assert.equal(isCopy("Archived Notes", "sample.approved"), false);
    assert.equal(isCopy(null, "sample.approved"), false);

    const varRef = variant("sample.variants", "streaming");
    assert.deepEqual(varRef, { copy: "sample.variants", variant: "streaming" });
    assert.equal(isCopy(varRef, "sample.variants"), true);
  });

  void it("resolves plain text and preserves raw strings", () => {
    assert.equal(plain(store, copy("sample.approved", { title: "My thread" })), "Archived My thread");
    assert.equal(plain(store, variant("sample.variants", "streaming")), "Thinking...");
    assert.equal(plain(store, "Raw data"), "Raw data");
    assert.equal(resolveCopyRef(store, copy("sample.variants", undefined, "idle")).text, "Idle");
    assert.equal(copyText(store, "sample.missing").draft, true);
  });

  void it("marks draft spans while excluding interpolated parameters and plain strings", () => {
    assert.deepEqual(draftAt(store, copy("sample.draft", { path: "~/x" })), [
      true,
      true,
      true,
      true,
      false,
      false,
      false,
    ]);
    assert.deepEqual(draftAt(store, copy("sample.approved", { title: "A" })), Array(10).fill(false));
    assert.deepEqual(draftAt(store, "abc"), [false, false, false]);
  });
});
