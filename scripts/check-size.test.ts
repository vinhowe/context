import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { codeLines, fileProblems, formatProblems, ratchet, wanted } from "./check-size.ts";

const makeLines = (n: number): string => Array.from({ length: n }, (_, i) => `const x${i} = ${i};`).join("\n");

void describe("fileProblems", () => {
  void it("enforces 450-line cap on non-test files and 500-line cap on test files", () => {
    assert.equal(codeLines(makeLines(450), ".ts"), 450);
    assert.deepEqual(fileProblems("apps/canvas-web/src/lib/controller.svelte.ts", makeLines(450)), []);

    const over = fileProblems("apps/canvas-web/src/lib/controller.svelte.ts", makeLines(451));
    assert.equal(over.length, 1);
    assert.ok(over[0]);
    assert.equal(over[0].rule, "file-size");
    assert.equal(over[0].value, 451);
    assert.equal(over[0].limit, 450);

    assert.deepEqual(fileProblems("apps/canvas-web/src/lib/controller.test.ts", makeLines(500)), []);
    const testOver = fileProblems("apps/canvas-web/src/lib/controller.test.ts", makeLines(501));
    assert.equal(testOver.length, 1);
    assert.ok(testOver[0]);
    assert.equal(testOver[0].rule, "file-size");
    assert.equal(testOver[0].limit, 500);
  });

  void it("enforces 450/500-line caps on Rust and Swift files while ignoring comments and blanks", () => {
    assert.equal(wanted("crates/canvas-engine/src/select.rs"), true);
    assert.equal(wanted("crates/canvas-engine/tests/aspect_lock.rs"), true);
    assert.equal(wanted("apps/canvas-ipad/Sources/CanvasToolbarView.swift"), true);
    assert.equal(wanted("apps/canvas-ipad/Tests/CanvasIPadTests/TrackATests.swift"), true);
    assert.equal(wanted("target/debug/build/foo.rs"), false);
    assert.equal(wanted("vendor/t3code/foo.rs"), false);

    const rustLines = (n: number): string =>
      [
        "/// Doc comment",
        "/* block\ncomment */",
        "",
        ...Array.from({ length: n }, (_, i) => `let x_${i} = ${i};`),
      ].join("\n");
    const swiftLines = (n: number): string =>
      ["// Swift comment", "/* block */", "", ...Array.from({ length: n }, (_, i) => `let x${i} = ${i}`)].join("\n");

    assert.equal(codeLines(rustLines(450), ".rs"), 450);
    assert.deepEqual(fileProblems("crates/canvas-engine/src/new_mod.rs", rustLines(450)), []);
    const rustOver = fileProblems("crates/canvas-engine/src/new_mod.rs", rustLines(451));
    assert.equal(rustOver.length, 1);
    assert.ok(rustOver[0]);
    assert.equal(rustOver[0].rule, "file-size");
    assert.equal(rustOver[0].limit, 450);

    assert.deepEqual(fileProblems("crates/canvas-engine/tests/new_test.rs", rustLines(500)), []);
    assert.deepEqual(fileProblems("crates/canvas-engine/src/foo_tests.rs", rustLines(500)), []);
    const rustTestOver = fileProblems("crates/canvas-engine/tests/new_test.rs", rustLines(501));
    assert.equal(rustTestOver.length, 1);
    assert.equal(rustTestOver[0]?.limit, 500);

    assert.equal(codeLines(swiftLines(450), ".swift"), 450);
    assert.deepEqual(fileProblems("apps/canvas-ipad/Sources/NewView.swift", swiftLines(450)), []);
    const swiftOver = fileProblems("apps/canvas-ipad/Sources/NewView.swift", swiftLines(451));
    assert.equal(swiftOver.length, 1);
    assert.equal(swiftOver[0]?.limit, 450);

    assert.deepEqual(fileProblems("apps/canvas-ipad/Tests/CanvasIPadTests/NewTests.swift", swiftLines(500)), []);
    const swiftTestOver = fileProblems("apps/canvas-ipad/Tests/CanvasIPadTests/NewTests.swift", swiftLines(501));
    assert.equal(swiftTestOver.length, 1);
    assert.equal(swiftTestOver[0]?.limit, 500);
  });

  void it("flags arbitrary -b/-c overflow filenames in scripts/ while allowing domain names", () => {
    const overflow = fileProblems("scripts/e2e-scenarios-b.ts", "export const ok = 1;\n");
    assert.equal(overflow.length, 1);
    assert.equal(overflow[0]?.rule, "overflow-filename");

    const overflowSubdir = fileProblems("scripts/e2e-slice5/tier4-scenarios-c.ts", "export const ok = 1;\n");
    assert.equal(overflowSubdir.length, 1);
    assert.equal(overflowSubdir[0]?.rule, "overflow-filename");

    const overflowTest = fileProblems("scripts/foo-b.test.ts", "export const ok = 1;\n");
    assert.equal(overflowTest.length, 1);
    assert.equal(overflowTest[0]?.rule, "overflow-filename");

    assert.deepEqual(fileProblems("scripts/verify-canvas-3b.ts", "export const ok = 1;\n"), []);
    assert.deepEqual(fileProblems("scripts/check-size.ts", "export const ok = 1;\n"), []);
    assert.deepEqual(fileProblems("apps/canvas-web/src/lib/foo-b.ts", "export const ok = 1;\n"), []);
  });
});

void describe("ratchet", () => {
  void it("excuses existing overflow filenames in HEAD while failing newly added ones", () => {
    const existing = fileProblems("scripts/e2e-t3-pairwise-b.ts", "export const a = 1;\n");
    assert.deepEqual(ratchet(existing, existing), []);

    const added = fileProblems("scripts/new-suite-b.ts", "export const a = 1;\n");
    assert.deepEqual(ratchet([], added), added);
  });

  void it("ratchets existing oversized Rust and Swift files without allowing growth", () => {
    const rsBefore = fileProblems("crates/canvas-engine/src/select.rs", makeLines(600));
    const rsSame = fileProblems("crates/canvas-engine/src/select.rs", makeLines(600));
    const rsShrunk = fileProblems("crates/canvas-engine/src/select.rs", makeLines(590));
    const rsGrown = fileProblems("crates/canvas-engine/src/select.rs", makeLines(601));
    assert.deepEqual(ratchet(rsBefore, rsSame), []);
    assert.deepEqual(ratchet(rsBefore, rsShrunk), []);
    assert.deepEqual(ratchet(rsBefore, rsGrown), rsGrown);

    const swiftBefore = fileProblems("apps/canvas-ipad/Sources/MetalCanvasRenderer.swift", makeLines(520));
    const swiftSame = fileProblems("apps/canvas-ipad/Sources/MetalCanvasRenderer.swift", makeLines(520));
    const swiftGrown = fileProblems("apps/canvas-ipad/Sources/MetalCanvasRenderer.swift", makeLines(521));
    assert.deepEqual(ratchet(swiftBefore, swiftSame), []);
    assert.deepEqual(ratchet(swiftBefore, swiftGrown), swiftGrown);
  });
});

void describe("formatProblems", () => {
  void it("steers remediation toward cohesive modules and away from callback bags and overflow splits", () => {
    const problem = fileProblems("apps/canvas-web/src/lib/big.ts", makeLines(460));
    const msg = formatProblems(problem, "files");
    assert.match(msg, /cohesive domain module/);
    assert.match(msg, /\.svelte\.ts/);
    assert.match(msg, /callback bags/);
    assert.match(msg, /-b\/-c overflow/);
    assert.doesNotMatch(msg, /split it up rather than raise the limit/);
  });
});
