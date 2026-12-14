import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { mkDiskTempDir } from "./disk-tmp.ts";
import { readIndexFiles } from "./lib/check-git.ts";
import { ratchetInvariants } from "./check-invariants.ts";
import {
  checkAgentContextBudget,
  checkAgentsUiPrimitives,
  checkCaseCollisions,
  checkCopyCatalogRefs,
  checkDocPaths,
  parseCatalogKeys,
} from "./invariants-repo-rules.ts";
import { checkMetalPerFrameJson, lintInvariantFile } from "./invariants-rules.ts";

void describe("repo-wide invariants", () => {
  void it("detects macOS case-insensitive filename collisions", () => {
    const problems = checkCaseCollisions(["apps/sidebar/Foo.ts", "apps/sidebar/foo.ts", "apps/sidebar/bar.ts"]);
    assert.equal(problems.length, 1);
    assert.equal(problems[0]?.rule, "invariant/no-case-collision");
  });

  void it("rejects focus-trapping primitives in shared UI and packages/agents UI", () => {
    assert.deepEqual(
      checkAgentsUiPrimitives([
        "Badge.svelte",
        "Button.svelte",
        "FloatingBar.svelte",
        "FloatingSurface.svelte",
        "Kbd.svelte",
        "Separator.svelte",
      ]),
      [],
    );
    assert.deepEqual(checkAgentsUiPrimitives(["badge", "button", "kbd"], "packages/agents/src/components/ui"), []);
    const problems = checkAgentsUiPrimitives(["Badge.svelte", "Dialog.svelte", "select"]);
    assert.deepEqual(
      problems.map((p) => p.subject),
      ["dialog", "select"],
    );
  });

  void it("validates static copy catalog keys against copy/catalog.toml", () => {
    const keys = parseCatalogKeys('[entries."app.title"]\nstatus = "draft"\n[entries."agents.send"]\n');
    const svelte = `<Copy id="app.title" /><Text id="agents.missing" />{copy("agents.send")}{variant("agents.nope", "a")}`;
    const problems = checkCopyCatalogRefs("packages/agents/src/Foo.svelte", svelte, keys);
    assert.deepEqual(
      problems.map((p) => p.subject),
      ["agents.missing", "agents.nope"],
    );
  });

  void it("bans Canvas 2D fallback in canvas-web gpu unless explicitly justified", () => {
    const bad = `const ctx = canvas.getContext("2d");`;
    assert.equal(lintInvariantFile("apps/canvas-web/src/lib/gpu/fallback.ts", bad).length, 1);
    const ok = `// invariant-ignore: no-canvas2d-in-gpu -- 1x1 probe\nconst ctx = canvas.getContext("2d");`;
    assert.deepEqual(lintInvariantFile("apps/canvas-web/src/lib/gpu/probe.ts", ok), []);
  });

  void it("bans WebGL and WebGL2 contexts and rendering context types repo-wide", () => {
    const bad = [
      `const a = canvas.getContext("webgl");`,
      `const b = canvas.getContext("webgl2", { antialias: true });`,
      `const c = canvas.getContext('experimental-webgl');`,
      `type Ctx = WebGLRenderingContext | WebGL2RenderingContext;`,
      `// getContext("webgl2") in a comment is ignored`,
    ].join("\n");
    const problems = lintInvariantFile("apps/canvas-web/src/lib/scene.ts", bad);
    assert.equal(problems.length, 5);
    assert.ok(problems.every((p) => p.rule === "invariant/no-webgl"));

    const suppressed = `// invariant-ignore: no-webgl -- explicit test fixture\nconst gl = canvas.getContext("webgl2");`;
    assert.deepEqual(lintInvariantFile("apps/canvas-web/src/lib/fixture.ts", suppressed), []);
  });

  void it("bans raw new ResizeObserver() in sidebar renderer outside lib/resize.ts", () => {
    const bad = `const ro = new ResizeObserver(() => {});`;
    assert.equal(lintInvariantFile("apps/sidebar/src/renderer/src/lib/foo.ts", bad).length, 1);
    assert.deepEqual(lintInvariantFile("apps/sidebar/src/renderer/src/lib/resize.ts", bad), []);
  });

  void it("bans raw window.sidebar in sidebar renderer outside lib/ipc.ts and tests", () => {
    const bad = `window.sidebar.contextReady();`;
    const problems = lintInvariantFile("apps/sidebar/src/renderer/src/lib/foo.ts", bad);
    assert.deepEqual(
      problems.map((p) => p.rule),
      ["invariant/no-raw-window-sidebar"],
    );
    assert.deepEqual(lintInvariantFile("apps/sidebar/src/renderer/src/lib/ipc.ts", bad), []);
    assert.deepEqual(lintInvariantFile("apps/sidebar/src/renderer/src/lib/foo.test.ts", bad), []);
  });

  void it("detects broken backticked file paths in active markdown docs while ignoring code fences and globs", () => {
    const md = [
      "See `scripts/check.ts` and `docs/missing.md` and `crates/*/clippy.toml`.",
      "```sh",
      "cat `docs/fake-in-fence.md`",
      "```",
    ].join("\n");
    const existing = new Set(["scripts/check.ts"]);
    const problems = checkDocPaths("AGENTS.md", md, (p) => existing.has(p));
    assert.deepEqual(
      problems.map((p) => [p.rule, p.subject]),
      [["invariant/broken-doc-paths", "docs/missing.md"]],
    );
  });

  void it("enforces byte budgets on always-loaded root and scoped agent instruction files", () => {
    assert.deepEqual(
      checkAgentContextBudget([
        { path: "AGENTS.md", bytes: 6500 },
        { path: "CLAUDE.md", bytes: 11 },
        { path: "apps/sidebar/CLAUDE.md", bytes: 1500 },
      ]),
      [],
    );
    const problems = checkAgentContextBudget([
      { path: "AGENTS.md", bytes: 8000 },
      { path: "CLAUDE.md", bytes: 11 },
      { path: "apps/sidebar/CLAUDE.md", bytes: 3200 },
    ]);
    assert.deepEqual(
      problems.map((p) => [p.rule, p.subject]),
      [
        ["invariant/agent-context-budget", "apps/sidebar/CLAUDE.md"],
        ["invariant/agent-context-budget", "root-context"],
      ],
    );
  });

  void it("bans Lucide icon imports and points callers to @context/ui Icon", () => {
    const bad = `import { Search } from "@lucide/svelte";\nimport X from "@lucide/svelte/icons/x";`;
    const problems = lintInvariantFile("packages/agents/src/Foo.svelte", bad);
    assert.deepEqual(
      problems.map((p) => [p.rule, p.subject]),
      [
        ["invariant/no-lucide-icons", "@lucide/svelte"],
        ["invariant/no-lucide-icons", "@lucide/svelte/icons/x"],
      ],
    );
  });

  void it("bans per-frame *_json FFI calls inside MetalCanvasRenderer.draw(in:)", () => {
    const swift = `
      func helper() { _ = canvas_overlay_json(ptr) }
      func draw(in view: MTKView) {
        let s = canvas_selection_json(ptr)
      }
    `;
    const problems = checkMetalPerFrameJson("apps/canvas-ipad/Sources/MetalCanvasRenderer.swift", swift);
    assert.equal(problems.length, 1);
    assert.equal(problems[0]?.subject, "canvas_selection_json");
  });
});

void describe("test-hygiene and suppression invariants", () => {
  void it("flags wall-clock, real-time waits, polling loops, unreasoned skips, and test-in-loop", () => {
    const testSrc = `
      // @vitest-environment jsdom
      const t = Date.now();
      for (const x of items) {
        it("case", async () => {
          setTimeout(() => {}, 10);
          while (pending) { await tick(); }
        });
      }
      it.skip("broken", () => {});
      // -- tracked in issue 123
      it.skip("tracked", () => {});
    `;
    const rules = lintInvariantFile("apps/canvas-web/src/lib/foo.test.ts", testSrc).map((p) => p.rule);
    assert.ok(rules.includes("invariant/no-dom-test-env"));
    assert.ok(rules.includes("invariant/no-wall-clock-in-tests"));
    assert.ok(rules.includes("invariant/no-real-time-wait-in-tests"));
    assert.ok(rules.includes("invariant/no-polling-loop-in-tests"));
    assert.ok(rules.includes("invariant/no-test-in-loop"));
    assert.equal(rules.filter((r) => r === "invariant/no-unreasoned-skip-or-timeout").length, 1);
  });

  void it("does not false-positive RegExp.test(), assertions in loops before next it(), fixed Date strings, or string literals", () => {
    const testSrc = `
      const fixed = new Date("2026-10-05T00:00:00Z");
      it("first", () => {
        for (const s of list) { assert.ok(/foo/.test(s)); }
        assert.ok(doc.includes("setTimeout(attachWheelFallback,0)"));
      });
      it("second", async () => {
        while (n < 3) { n++; }
        await flush();
      });
    `;
    assert.deepEqual(lintInvariantFile("apps/canvas-web/src/lib/foo.test.ts", testSrc), []);
  });

  void it("requires reasons on JS/TS and Rust lint suppressions", () => {
    const ts = `
      // eslint-disable-next-line no-console
      console.log(1);
      // eslint-disable-next-line no-console -- CLI reporter
      console.log(2);
      // @ts-ignore
      const a = 1;
      // @ts-expect-error -- testing invalid input
      const b = 2;
    `;
    const tsProblems = lintInvariantFile("apps/canvas-web/src/lib/foo.ts", ts).filter(
      (p) => p.rule === "invariant/require-suppression-reason",
    );
    assert.deepEqual(
      tsProblems.map((p) => p.subject),
      ["eslint-disable-next-line", "@ts-ignore"],
    );

    const rs = `#[allow(clippy::too_many_arguments)]\n#[allow(clippy::too_many_arguments, reason = "C ABI")]`;
    const rsProblems = lintInvariantFile("crates/canvas-engine/src/foo.rs", rs);
    assert.equal(rsProblems.length, 1);
  });

  void it("requires a reason comment on Svelte $effect calls while ignoring $effect.tracking()", () => {
    const svelte = `
      <script lang="ts">
        const tracked = $effect.tracking();
        $effect(() => { selectedIndex = 0; });
        // invariant-ignore: no-unreasoned-effect -- syncs <dialog>.showModal() with open prop
        $effect(() => { el?.showModal(); });
        $effect.pre(() => { scrollToBottom(); });
      </script>
    `;
    const hits = lintInvariantFile("apps/canvas-web/src/lib/Foo.svelte", svelte);
    assert.deepEqual(
      hits.map((p) => [p.rule, p.subject]),
      [
        ["invariant/no-unreasoned-effect", "$effect"],
        ["invariant/no-unreasoned-effect", "$effect.pre"],
      ],
    );
    assert.deepEqual(lintInvariantFile("apps/canvas-web/src/lib/Foo.svelte.test.ts", "$effect(() => {});"), []);
  });

  void it("flags async work and self-mutating $state reads inside raw $effect while allowing watch and untrack", () => {
    const buggy = `
      <script lang="ts">
        let config = $state<string | null>(null);
        // invariant-ignore: no-unreasoned-effect -- test fixture
        $effect(() => {
          if (config) return;
          void fetch("/api/session/mcp").then((r) => { config = r.url; });
        });
      </script>
    `;
    const hits = lintInvariantFile("apps/canvas-web/src/lib/Buggy.svelte", buggy);
    assert.deepEqual(
      hits.map((p) => [p.rule, p.subject]),
      [
        ["invariant/no-async-in-raw-effect", "$effect"],
        ["invariant/no-effect-self-mutation", "config"],
      ],
    );

    const safe = `
      <script lang="ts">
        let config = $state<string | null>(null);
        // invariant-ignore: no-unreasoned-effect -- focuses input after DOM flush
        $effect(() => {
          if (untrack(() => config)) return;
          void tick().then(() => inputEl?.focus());
        });
        watch(() => open, (isOpen) => {
          if (!isOpen || config) return;
          void fetch("/api/session/mcp").then((r) => { config = r.url; });
        });
      </script>
    `;
    assert.deepEqual(lintInvariantFile("apps/canvas-web/src/lib/Safe.svelte", safe), []);
    assert.deepEqual(
      lintInvariantFile(
        "packages/ui/src/watch.svelte.ts",
        "// invariant-ignore: no-unreasoned-effect -- watch wrapper\n$effect(() => { const v = source(); return untrack(() => fn(v)); });",
      ),
      [],
    );
  });

  void it("ratchets per-file findings while keeping always-clean test-hygiene rules strict", () => {
    const oldComment = {
      file: "a.test.ts",
      line: 1,
      rule: "invariant/no-low-value-comments" as const,
      subject: "narration-comment",
      message: "old",
    };
    const alwaysClean = [
      {
        file: "a.test.ts",
        line: 2,
        rule: "invariant/no-dom-test-env" as const,
        subject: "jsdom",
        message: "always",
      },
      {
        file: "a.test.ts",
        line: 3,
        rule: "invariant/no-wall-clock-in-tests" as const,
        subject: "Date.now()",
        message: "always",
      },
      {
        file: "a.test.ts",
        line: 4,
        rule: "invariant/no-real-time-wait-in-tests" as const,
        subject: "timer-wait",
        message: "always",
      },
      {
        file: "a.test.ts",
        line: 5,
        rule: "invariant/no-polling-loop-in-tests" as const,
        subject: "polling-loop",
        message: "always",
      },
      {
        file: "a.test.ts",
        line: 6,
        rule: "invariant/no-test-in-loop" as const,
        subject: "test-in-loop",
        message: "always",
      },
    ];
    assert.deepEqual(ratchetInvariants([oldComment, ...alwaysClean], [oldComment, ...alwaysClean]), alwaysClean);
  });

  void it("enforces top-layer popover primitive, embedded canvas viewport bounds, and no fixed inside FloatingBar", () => {
    const badSelection = `<script>el.showPopover(); const w = window.innerWidth;</script><div popover="manual" class="fixed bottom-4"></div>`;
    const hits = lintInvariantFile("apps/canvas-web/src/lib/components/SelectionFoo.svelte", badSelection);
    assert.deepEqual(
      hits.map((p) => [p.rule, p.subject]),
      [
        ["invariant/no-raw-popover-api", "showPopover()"],
        ["invariant/no-raw-popover-api", 'popover="manual"'],
        ["invariant/no-window-viewport-in-embedded-canvas", "window.innerWidth"],
        ["invariant/no-raw-popover-api", "fixed-in-floating-bar"],
      ],
    );

    // Sanctioned gateways pass cleanly.
    assert.deepEqual(
      lintInvariantFile("packages/ui/src/top-layer-popover.ts", "node.showPopover(); node.hidePopover();"),
      [],
    );
    assert.deepEqual(
      lintInvariantFile("apps/canvas-web/src/lib/components/TopLayerPopover.svelte", '<div popover="manual"></div>'),
      [],
    );
    assert.deepEqual(lintInvariantFile("packages/ui/src/Tooltip.svelte", '<div popover="manual"></div>'), []);
  });

  void it("enforces Metal draw semaphore ordering, off-main-thread waitUntilCompleted, and bounded Swift image decode", () => {
    const badRenderer = `
      func draw(in view: MTKView) {
        guard let drawable = view.currentDrawable else { return }
        frameSemaphore.wait()
        cmdBuf.waitUntilCompleted()
      }
    `;
    const rendererHits = lintInvariantFile("apps/canvas-ipad/Sources/MetalCanvasRenderer.swift", badRenderer);
    assert.deepEqual(
      rendererHits.map((p) => [p.rule, p.subject]),
      [
        ["invariant/no-main-thread-metal-wait", "frameSemaphore.wait()"],
        ["invariant/no-main-thread-metal-wait", "frameSemaphore-after-drawable"],
        ["invariant/no-main-thread-metal-wait", "waitUntilCompleted"],
      ],
    );

    const goodRenderer = `
      func draw(in view: MTKView) {
        guard frameSemaphore.wait(timeout: .now() + .milliseconds(4)) == .success else { return }
        guard let drawable = view.currentDrawable else { return }
      }
    `;
    assert.deepEqual(lintInvariantFile("apps/canvas-ipad/Sources/MetalCanvasRenderer.swift", goodRenderer), []);

    // MetalTextureUploader is the sole sanctioned off-main-thread waitUntilCompleted site.
    assert.deepEqual(
      lintInvariantFile("apps/canvas-ipad/Sources/MetalTextureUploader.swift", "cmdBuf.waitUntilCompleted()"),
      [],
    );

    const badDecode = `
      let img = CGImageSourceCreateImageAtIndex(src, 0, nil)
      let ui = UIImage(data: raw)
    `;
    assert.deepEqual(
      lintInvariantFile("apps/canvas-ipad/Sources/MetalImagePass.swift", badDecode).map((p) => [p.rule, p.subject]),
      [
        ["invariant/no-unbounded-image-decode", "CGImageSourceCreateImageAtIndex"],
        ["invariant/no-unbounded-image-decode", "UIImage(data:)"],
      ],
    );
    assert.deepEqual(lintInvariantFile("apps/canvas-ipad/Sources/BlobImageDecode.swift", badDecode), []);
  });

  void it("validates Swift CopyText/entry/showError keys against copy/catalog.toml", () => {
    const keys = parseCatalogKeys('[entries."app.title"]\n[entries."status.sync"]');
    const swift = `
      CopyText(id: "app.title", fallback: "Context")
      let x = review?.entry(id: "status.typo")?.template
      showError(id: "media.missing_key", fallback: "Err")
    `;
    const hits = checkCopyCatalogRefs("apps/canvas-ipad/Sources/Foo.swift", swift, keys);
    assert.deepEqual(
      hits.map((p) => [p.rule, p.subject]),
      [
        ["invariant/copy-catalog-keys", "status.typo"],
        ["invariant/copy-catalog-keys", "media.missing_key"],
      ],
    );
  });

  void it("enforces editor focusout scope helper and unified data-key-scope classifier", () => {
    const badEditor = `
      <script>
        function handleFocusOut(e) {
          if (!hostEl.contains(e.relatedTarget)) onClose();
        }
      </script>
      <div onfocusout={handleFocusOut}></div>
    `;
    assert.deepEqual(
      lintInvariantFile("apps/canvas-web/src/lib/components/CardEditorOverlay.svelte", badEditor).map((p) => [
        p.rule,
        p.subject,
      ]),
      [["invariant/no-raw-focusout-close", "onfocusout-relatedTarget"]],
    );

    const goodEditor = `
      <script>
        function handleFocusOut(e) {
          if (isFocusWithinEditorScope(hostEl, e.relatedTarget)) return;
          onClose();
        }
      </script>
      <div onfocusout={handleFocusOut}></div>
    `;
    assert.deepEqual(lintInvariantFile("apps/canvas-web/src/lib/components/CardEditorOverlay.svelte", goodEditor), []);

    const badScope = `
      const SEL = '.cm-editor, input, textarea, select, [contenteditable="true"]';
      const html = '<div data-embedded-surface data-shell-overlay></div>';
    `;
    assert.deepEqual(
      lintInvariantFile("packages/agents/src/lib/foo.ts", badScope).map((p) => [p.rule, p.subject]),
      [
        ["invariant/single-key-scope-classifier", "data-embedded-surface"],
        ["invariant/single-key-scope-classifier", "data-shell-overlay"],
        ["invariant/single-key-scope-classifier", "ad-hoc-editing-selector"],
      ],
    );
    // Canonical key-scope.ts is allowed to own the selector.
    assert.deepEqual(lintInvariantFile("packages/ui/src/key-scope.ts", badScope), []);
  });

  void it("flags synchronous state-mutating manual DOM blur/focusout listeners and accepts afterFocusLoss/queueMicrotask/window", () => {
    const bad = `
      const onFocusOut = () => setFocused(false);
      host.addEventListener("focusout", onFocusOut);
      node.addEventListener("blur", () => commit(false));
    `;
    assert.deepEqual(
      lintInvariantFile("packages/agents/src/components/Foo.svelte", bad).map((p) => [p.rule, p.subject]),
      [
        ["invariant/no-raw-dom-focus-loss", "addEventListener(focusout)"],
        ["invariant/no-raw-dom-focus-loss", "addEventListener(blur)"],
      ],
    );

    const good = `
      const onFocusOut = (e) => afterFocusLoss(host, e, () => setFocused(false));
      host.addEventListener("focusout", onFocusOut);
      doc.addEventListener("focusout", () => queueMicrotask(sync), true);
      window.addEventListener("blur", () => onBlur());
      win?.addEventListener("blur", () => onBlur());
      // invariant-ignore: no-raw-dom-focus-loss -- pure CodeMirror plugin
      view.dom.addEventListener("focusout", this.onFocusOut);
    `;
    assert.deepEqual(lintInvariantFile("packages/agents/src/components/Foo.svelte", good), []);
  });
});

void it("reads only staged bytes across multibyte content, unusual paths and partial edits", (t) => {
  const { dir, cleanup } = mkDiskTempDir("index-files-");
  t.after(cleanup);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir });
  git("init", "-q");
  const staged = new Map([
    ["a file.ts", "café\0line\n"],
    ["other\nname.swift", ""],
    ["last.svelte", "<Text />"],
  ]);
  for (const [path, text] of staged) writeFileSync(join(dir, path), text);
  git("add", ".");
  writeFileSync(join(dir, "a file.ts"), "unstaged");
  assert.deepEqual(readIndexFiles(dir, [...staged.keys()]), staged);
  assert.throws(() => readIndexFiles(dir, ["untracked.ts"]), /untracked.ts/);
});
