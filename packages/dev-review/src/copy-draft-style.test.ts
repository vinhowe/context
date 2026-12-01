import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const SRC_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SRC_DIR, "../../..");

void describe("draft copy dotted-amber styling without Comic Relief font swap (ctx-add3f4)", () => {
  void it("removes Comic Relief Matched and --font-draft from @context/ui-theme and marks .copy-draft with dotted amber underline", () => {
    const theme = readFileSync(resolve(REPO_ROOT, "packages/ui-theme/theme.css"), "utf8");
    assert.equal(theme.includes("Comic Relief Matched"), false, "theme.css must not define Comic Relief Matched");
    assert.equal(theme.includes("--font-draft"), false, "theme.css must not define --font-draft");
    assert.match(theme, /\.copy-draft\s*\{[\s\S]*text-decoration:\s*underline dotted var\(--color-draft\)/);
    // Keep the bundled Canvas sketch voice untouched
    assert.match(theme, /--font-sketch:\s*"Comic Relief"/);
  });

  void it("renders draft template segments in Copy.svelte with dotted amber underline without font swapping", () => {
    const copySvelte = readFileSync(resolve(SRC_DIR, "Copy.svelte"), "utf8");
    assert.equal(copySvelte.includes("Comic Relief"), false, "Copy.svelte must not reference Comic Relief");
    assert.equal(copySvelte.includes("--font-draft"), false, "Copy.svelte must not reference --font-draft");
    assert.match(copySvelte, /\.copy-draft\s*\{[\s\S]*text-decoration:\s*underline dotted var\(--color-draft/);
    assert.match(copySvelte, /data-copy-draft=/);
  });

  void it("keeps iPad CopyText strictly in DM Sans with dotted amber underline for draft copy", () => {
    const copySwift = readFileSync(resolve(REPO_ROOT, "apps/canvas-ipad/Sources/CopyText.swift"), "utf8");
    assert.equal(copySwift.includes("ComicRelief"), false, "CopyText.swift must not swap to ComicRelief");
    assert.equal(copySwift.includes("0.94"), false, "CopyText.swift must not apply 0.94x Comic Relief scaling");
    assert.match(
      copySwift,
      /\.underline\(status == \.draft,\s*pattern:\s*inReviewMode \? \.solid : \.dot,\s*color:\s*\.orange\)/,
    );
  });
});
