import assert from "node:assert/strict";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { ALWAYS_CLEAN_DESIGN_RULES, ratchetDesign } from "./check-design.ts";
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

  void it("flags raw Tailwind palette color utilities and steers toward semantic tokens", () => {
    const svelte = `<div class="text-red-500 hover:bg-red-500/10 border-blue-400 dark:text-amber-400 border-t-zinc-800/50"></div>`;
    const problems = lintDesignFile("apps/canvas-web/src/Foo.svelte", svelte, KNOWN);
    assert.deepEqual(
      problems.map((p) => [p.rule, p.subject]),
      [
        ["design/no-raw-values", "div:text-red-500"],
        ["design/no-raw-values", "div:bg-red-500/10"],
        ["design/no-raw-values", "div:border-blue-400"],
        ["design/no-raw-values", "div:text-amber-400"],
        ["design/no-raw-values", "div:border-t-zinc-800/50"],
      ],
    );
    assert.match(problems[0]?.message ?? "", /@context\/ui-theme semantic token/);

    const css = `.err { @apply bg-emerald-500/15 text-destructive; }`;
    const cssProblems = lintDesignFile("apps/canvas-web/src/foo.css", css, KNOWN);
    assert.deepEqual(
      cssProblems.map((p) => [p.rule, p.subject]),
      [["design/no-raw-values", "@apply:bg-emerald-500/15"]],
    );
  });

  void it("allows semantic tokens, scale steps, dynamic calc/min/max/env/var expressions, and selectors", () => {
    const svelte = `
      <div class="bg-surface text-destructive bg-muted/50 bg-black/50 text-white text-3xs p-3 rounded-panel z-50 w-[min(38rem,92vw)] top-[max(0.75rem,env(safe-area-inset-top))] rounded-[calc(var(--radius-panel)+var(--inset-bar))] [&_svg]:size-3.5 [@media(max-height:520px)]:gap-1"></div>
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
      <Button class="ml-auto shrink-0 px-2 rounded-full bg-muted shadow-md">Go</Button>
      <UiBadge class="shrink-0 rounded-sm border">Tag</UiBadge>
      <CustomCard class="rounded-full bg-surface shadow-md">Allowed</CustomCard>
    `;
    const problems = lintDesignFile("apps/canvas-web/src/Foo.svelte", svelte, KNOWN).filter(
      (p) => p.rule === "design/layout-only-class",
    );
    assert.deepEqual(
      problems.map((p) => [p.rule, p.subject]),
      [
        ["design/layout-only-class", "Button:rounded-full"],
        ["design/layout-only-class", "Button:bg-muted"],
        ["design/layout-only-class", "Button:shadow-md"],
        ["design/layout-only-class", "UiBadge:rounded-sm"],
        ["design/layout-only-class", "UiBadge:border"],
      ],
    );
  });
});

void describe("design/no-centered-dot", () => {
  void it("flags centered dot literals and HTML entities in Svelte template text", () => {
    const svelte = `
      <span>{count} · {label}</span>
      <span>Foo &middot; Bar</span>
      <span>Baz &#183; Qux &#xb7; End</span>
    `;
    const problems = lintDesignFile("apps/canvas-web/src/Foo.svelte", svelte, KNOWN).filter(
      (p) => p.rule === "design/no-centered-dot",
    );
    assert.equal(problems.length, 4);
    assert.ok(problems.every((p) => p.rule === "design/no-centered-dot" && p.subject === "·"));
  });

  void it("ignores centered dots in comments, scripts, styles, or design-ignored lines", () => {
    const svelte = `
      <script lang="ts">
        // Never render · in UI text
        const note = "commentary · only";
      </script>
      <!-- Never use · in markup -->
      <!-- design-ignore: no-centered-dot -->
      <span>Allowed · once</span>
      <style>/* · */</style>
    `;
    const problems = lintDesignFile("apps/canvas-web/src/Foo.svelte", svelte, KNOWN).filter(
      (p) => p.rule === "design/no-centered-dot",
    );
    assert.deepEqual(problems, []);
  });
});

void describe("design/svelte-ignore-reason", () => {
  void it("flags unreasoned svelte-ignore comments and accepts documented ones", () => {
    const svelte = `
      <script lang="ts">
        // svelte-ignore state_referenced_locally
        const a = 1;
        // svelte-ignore state_referenced_locally -- intentionally captures initial seed
        const b = 2;
      </script>
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div></div>
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <div></div>
      <!-- svelte-ignore a11y_no_static_element_interactions --   -->
      <div></div>
      <!-- svelte-ignore a11y_no_static_element_interactions -- keyboard handled at canvas root -->
      <div></div>
      <!-- svelte-ignore a11y_media_has_caption (short silent dev preview clip) -->
      <video></video>
      <!-- svelte-ignore a11y_no_static_element_interactions: backdrop click closes dialog -->
      <div></div>
      <!-- svelte-ignore a11y_no_static_element_interactions
           non-interactive backdrop wrapper -->
      <div></div>
    `;
    const problems = lintDesignFile("apps/canvas-web/src/Foo.svelte", svelte, KNOWN);
    assert.deepEqual(
      problems.map((p) => [p.rule, p.subject]),
      [
        ["design/svelte-ignore-reason", "a11y_no_static_element_interactions"],
        ["design/svelte-ignore-reason", "a11y_click_events_have_key_events,a11y_no_static_element_interactions"],
        ["design/svelte-ignore-reason", "a11y_no_static_element_interactions"],
        ["design/svelte-ignore-reason", "state_referenced_locally"],
      ],
    );
  });
});

void describe("design/copy-and-taste", () => {
  void it("flags centered dots, em dashes, and Unicode symbols in copy/catalog.toml and UI code", () => {
    const toml = `[entries."foo.bar"]\nstatus = "draft"\ntemplate = "A · B — ✓"\n`;
    const tomlRules = lintDesignFile("copy/catalog.toml", toml, KNOWN).map((p) => p.rule);
    assert.deepEqual(tomlRules, ["design/no-centered-dot", "design/no-em-dash-copy", "design/no-unicode-ui-symbols"]);

    const ts = `export const label = "Host · ready";\nconst re = /[\\s·]/;\n`;
    const tsProblems = lintDesignFile("apps/canvas-web/src/lib/live.ts", ts, KNOWN);
    assert.equal(tsProblems.length, 1);
    assert.equal(tsProblems[0]?.rule, "design/no-centered-dot");

    const swift = `let s = "A · B — C"\nText("Save changes")`;
    const swiftProblems = lintDesignFile("apps/canvas-ipad/Sources/Foo.swift", swift, KNOWN);
    assert.deepEqual(
      swiftProblems.map((p) => p.rule),
      ["design/no-centered-dot", "design/no-em-dash-copy", "design/no-hardcoded-copy"],
    );

    const rust = `let s = format!("**{} · {}**", a, b);`;
    const rustProblems = lintDesignFile("apps/canvas-server/src/mcp_collab.rs", rust, KNOWN);
    assert.deepEqual(
      rustProblems.map((p) => p.rule),
      ["design/no-centered-dot"],
    );
  });

  void it("flags modern-web-guidance anti-patterns and hardcoded Svelte copy while exempting agents/sidebar dialogs", () => {
    const svelte = `
      <script lang="ts">
        window.addEventListener("scroll", onScroll);
        window.addEventListener("wheel", onWheel, { passive: false });
      </script>
      <div role="dialog" onclick={open}>
        <input placeholder="Search boards" />
        <span class="animate-pulse z-[9999]">Hardcoded label</span>
        <span class="animate-spin motion-reduce:animate-none"><Copy id="app.title" /></span>
        <kbd>Esc</kbd>
      </div>
      <style>
        .box { -ms-overflow-style: none; z-index: 9995; }
        @keyframes fade { from { opacity: 0; } to { opacity: 1; } }
      </style>
    `;
    const canvasRules = lintDesignFile("apps/canvas-web/src/Foo.svelte", svelte, KNOWN).map((p) => p.rule);
    assert.ok(canvasRules.includes("design/no-hardcoded-copy"));
    assert.ok(canvasRules.includes("web/no-custom-dialog-div"));
    assert.ok(canvasRules.includes("web/no-clickable-div"));
    assert.ok(canvasRules.includes("web/require-reduced-motion"));
    assert.ok(canvasRules.includes("web/no-non-passive-scroll-touch"));
    assert.ok(canvasRules.includes("web/no-legacy-css-prefixes"));
    assert.ok(canvasRules.includes("web/no-mega-zindex"));

    // Agents & Sidebar deliberately own root vim focus and cannot use focus-trapping <dialog>.
    const agentsRules = lintDesignFile("packages/agents/src/Foo.svelte", `<div role="dialog"></div>`, KNOWN).map(
      (p) => p.rule,
    );
    assert.ok(!agentsRules.includes("web/no-custom-dialog-div"));
  });

  void it("flags Sparkles, native title tooltips (except iframe), Unicode glyphs, and unscoped :has()", () => {
    const svelte = `
      <script lang="ts">
        import { Sparkles } from "@lucide/svelte";
      </script>
      <button type="button" title="Save">✓</button>
      <iframe title="Sandbox"></iframe>
      <Sparkles />
      <span>⌘K</span>
      <style>
        :root:has(.open) { overflow: hidden; }
        .card:has(.badge) { padding: 4px; }
      </style>
    `;
    const problems = lintDesignFile("apps/canvas-web/src/Foo.svelte", svelte, KNOWN);
    assert.deepEqual(
      problems.map((p) => [p.rule, p.subject]),
      [
        ["design/no-unicode-ui-symbols", "✓"],
        ["design/no-native-title-tooltip", "button:title"],
        ["design/no-sparkles-icon", "Sparkles"],
        ["design/no-sparkles-icon", "Sparkles"],
        ["design/no-unscoped-has", ":has()"],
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

  void it("never excuses ALWAYS_CLEAN_DESIGN_RULES even when present in the baseline", () => {
    const expectedAlwaysClean = [
      "design/no-centered-dot",
      "design/no-em-dash-copy",
      "design/no-sparkles-icon",
      "design/button-has-type",
      "design/svelte-ignore-reason",
      "design/no-important",
      "web/no-legacy-css-prefixes",
      "web/no-non-passive-scroll-touch",
      "web/no-clickable-div",
      "web/require-reduced-motion",
      "web/no-mega-zindex",
    ] as const;

    for (const rule of expectedAlwaysClean) {
      assert.ok(ALWAYS_CLEAN_DESIGN_RULES.has(rule), `expected ${rule} to be always-clean`);
      const problem = { file: "a.svelte", line: 10, rule, subject: "x", message: "violation" };
      assert.deepEqual(ratchetDesign([problem], [problem]), [problem]);
    }

    assert.ok(!ALWAYS_CLEAN_DESIGN_RULES.has("design/no-raw-values"));
    assert.ok(!ALWAYS_CLEAN_DESIGN_RULES.has("design/no-hardcoded-copy"));
    assert.ok(!ALWAYS_CLEAN_DESIGN_RULES.has("design/no-native-title-tooltip"));
    assert.ok(!ALWAYS_CLEAN_DESIGN_RULES.has("design/layout-only-class"));
    assert.ok(!ALWAYS_CLEAN_DESIGN_RULES.has("web/no-custom-dialog-div"));
  });
});
