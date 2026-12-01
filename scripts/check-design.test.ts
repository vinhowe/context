import assert from "node:assert/strict";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { ratchetDesign } from "./check-design.ts";
import { collectKnownTokens, lintDesignFile } from "./design-rules.ts";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const KNOWN = new Set(["--color-foreground", "--color-surface", "--radius-panel", "--inset-bar", "--topbar-height"]);

void describe("design/no-important", () => {
  void it("flags prefix, suffix, and variant important modifiers in Svelte classes and CSS @apply", () => {
    const svelte = `<div class="!p-2 hover:!bg-red-500 sm:text-xs! flex"></div>`;
    const problems = lintDesignFile("apps/canvas-web/src/Foo.svelte", svelte, KNOWN);
    assert.deepEqual(
      problems.filter((p) => p.rule === "design/no-important").map((p) => p.subject),
      ["div:!p-2", "div:hover:!bg-red-500", "div:sm:text-xs!"],
    );

    const css = `.box { @apply !mt-2 p-2; }`;
    const cssProblems = lintDesignFile("apps/canvas-web/src/foo.css", css, KNOWN);
    assert.equal(cssProblems.length, 1);
    assert.equal(cssProblems[0]?.rule, "design/no-important");
  });

  void it("honors design-ignore comments on same or preceding line", () => {
    const svelte = `
      <!-- design-ignore: no-important -->
      <div class="!hidden"></div>
    `;
    const problems = lintDesignFile("apps/canvas-web/src/Foo.svelte", svelte, KNOWN);
    assert.equal(problems.length, 0);
  });
});

void describe("design/no-raw-values", () => {
  void it("flags raw arbitrary colors, lengths, radii, font sizes, and z-indices", () => {
    const svelte = `<div class="bg-[#fff] text-[rgb(1,2,3)] p-[12px] rounded-[6px] text-[10px] z-[50]"></div>`;
    const problems = lintDesignFile("apps/canvas-web/src/Foo.svelte", svelte, KNOWN);
    assert.deepEqual(
      problems.map((p) => [p.rule, p.subject]),
      [
        ["design/no-raw-values", "div:bg-[#fff]"],
        ["design/no-raw-values", "div:text-[rgb(1,2,3)]"],
        ["design/no-raw-values", "div:p-[12px]"],
        ["design/no-raw-values", "div:rounded-[6px]"],
        ["design/no-raw-values", "div:text-[10px]"],
        ["design/no-raw-values", "div:z-[50]"],
      ],
    );
  });

  void it("allows semantic tokens, scale steps, dynamic calc/min/max/env/var expressions, and selectors", () => {
    const svelte = `
      <div class="bg-surface text-3xs p-3 rounded-panel z-50 w-[min(38rem,92vw)] top-[max(0.75rem,env(safe-area-inset-top))] rounded-[calc(var(--radius-panel)+var(--inset-bar))] [&_svg]:size-3.5 [@media(max-height:520px)]:gap-1"></div>
    `;
    const problems = lintDesignFile("apps/canvas-web/src/Foo.svelte", svelte, KNOWN);
    assert.deepEqual(problems, []);
  });
});

void describe("design/known-tokens", () => {
  void it("flags undefined var(--...) and Tailwind v4 (--...) custom property references", () => {
    const svelte = `<div class="h-(--topbar-height) bg-(--color-typo)" style="color: var(--color-fg)"></div>`;
    const problems = lintDesignFile("apps/canvas-web/src/Foo.svelte", svelte, KNOWN);
    assert.deepEqual(
      problems.map((p) => [p.rule, p.subject]),
      [
        ["design/known-tokens", "--color-fg"],
        ["design/known-tokens", "--color-typo"],
      ],
    );
  });

  void it("discovers @context/ui-theme tokens including micro-typography tokens from disk", () => {
    const repoTokens = collectKnownTokens(REPO_ROOT);
    assert.ok(repoTokens.has("--color-foreground"));
    assert.ok(repoTokens.has("--radius-panel"));
    assert.ok(repoTokens.has("--text-2xs"));
    assert.ok(repoTokens.has("--text-3xs"));
    assert.ok(repoTokens.has("--topbar-height"));
  });
});

void describe("design/layout-only-class", () => {
  void it("flags visual restyling on imported UI primitives while allowing layout classes and non-primitives", () => {
    const svelte = `
      <script lang="ts">
        import Button from "#lib/components/ui/button/Button.svelte";
        import { Badge as UiBadge } from "../lib/components/ui/badge";
        import CustomCard from "./CustomCard.svelte";
      </script>
      <Button class="ml-auto shrink-0 px-2 rounded-full bg-red-500 shadow-md">Go</Button>
      <UiBadge class="shrink-0 rounded-sm border">Tag</UiBadge>
      <CustomCard class="rounded-full bg-surface shadow-md">Allowed</CustomCard>
    `;
    const problems = lintDesignFile("apps/canvas-web/src/Foo.svelte", svelte, KNOWN);
    assert.deepEqual(
      problems.map((p) => [p.rule, p.subject]),
      [
        ["design/layout-only-class", "Button:rounded-full"],
        ["design/layout-only-class", "Button:bg-red-500"],
        ["design/layout-only-class", "Button:shadow-md"],
        ["design/layout-only-class", "UiBadge:rounded-sm"],
        ["design/layout-only-class", "UiBadge:border"],
      ],
    );
  });
});

void describe("ratchetDesign", () => {
  void it("excuses unchanged baseline violations and reports only new or increased occurrences", () => {
    const oldProblem = {
      file: "a.svelte",
      line: 10,
      rule: "design/no-raw-values" as const,
      subject: "div:p-[12px]",
      message: "old",
    };
    const newProblem = {
      file: "a.svelte",
      line: 25,
      rule: "design/no-raw-values" as const,
      subject: "div:p-[12px]",
      message: "second occurrence",
    };
    assert.deepEqual(ratchetDesign([oldProblem], [{ ...oldProblem, line: 12 }]), []);
    assert.deepEqual(ratchetDesign([oldProblem], [oldProblem, newProblem]), [newProblem]);
  });
});
