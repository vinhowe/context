import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { codeLines, fileProblems, formatProblems, ratchet } from "./check-size.ts";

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
