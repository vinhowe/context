# Development practice audit

13 December 2026. The assigned worktree started at `62fea45e`. Local main was 12 commits ahead at `92f8b1f1` when compared. Results below identify the revision where that matters.

**Start with evidence a reviewer can trust.** The repo already has strong unit tests, a real Chrome driver, Rust simulation, cross-language generators, issue history and hardware access. The biggest risk is drawing the wrong conclusion from a passing command, an old snapshot or a build borrowed from a different checkout. The next investment should make the revision, scope and proof of each change visible together.

## What the audit changed

| Change | Reproduction and verification | Remaining limit |
| --- | --- | --- |
| [Worktree setup](../scripts/prepare-worktree.ts), `04060393` | Installation created an untracked directory symlink at the WASM output path. This made a fresh checkout dirty and exposed main to writes. Setup now seeds a private package once and migrates the old link. A real release build in the worktree preserved all four main file checksums. | A copied artifact can be stale. The shared Cargo target still needs care between concurrent builds. |
| [Branch checks](../scripts/check.ts), `2b1970ed` | A clean test commit with hardcoded Swift copy and a blocking Metal wait passed both checks before the fix. Both violations now fail against the selected base. Missing refs fail, the cache distinguishes bases, and only a full-suite pass satisfies `--all`. [CI](../.github/workflows/ci.yml) supplies the PR base or pre-push commit. | Hosted Actions has yet to run. A missing or unreachable event base now fails visibly. |
| [Issue context](../scripts/agent-feedback-context.ts), `5aae134f` | With only verification work pending, the hook directed agents to an empty ready queue. It now selects a populated queue. Antigravity deduplication stores a digest under the user's cache instead of writing the last prompt into a temporary file. | Existing temporary files were left untouched. This covers the repo's hook, not provider history. |
| [Staged checks](../scripts/check-invariants.ts), `d2c7ecd7` | A clean staged scan invoked `git show` 1,185 times. The copy check now uses one batch, with 19 remaining individual reads elsewhere. Median wall time for that command fell from 2.10 s to 0.36 s. Tests cover partially staged text, UTF-8, embedded delimiters and unusual names. | This timing measures the invariant command alone. The reader uses [Git 2.42's batch format](https://git-scm.com/docs/git-cat-file/2.42.0) and a 64 MiB output buffer. |

## Where to invest next

Ranked by observed exposure, consequence of a miss and implementation cost. Effort is relative. Each row can ship independently.

| Rank | Work | Effort | First useful result |
| --- | --- | --- | --- |
| 1 | Give sidebar regressions small, reproducible proofs | Medium | Reproduce one split-pane focus bug against a known broken commit and prove the fix in a real client. |
| 2 | Make one change plan drive local checks, pre-push and CI | Medium | A read-only plan explains the Git base, affected consumers, commands and missing prerequisites for a diff. |
| 3 | Make setup and teardown verifiable across worktrees | Small to medium | Catch stale WASM before a web test, and prove a T3 smoke run releases its own server. |
| 4 | Shorten review and verification queues | Small | A reviewer can reproduce a change from one issue entry and tell which build was seen. |
| 5 | Reduce cold feedback time and align CI with local builds | Medium | The first failure appears immediately and independent checks can start before WASM finishes. |
| 6 | Evaluate agent decisions against real repo failure cases | Small pilot | One offline scenario set catches a known bad decision and passes ordinary controls. |

### 1. Give the sidebar a precise regression signal

Of the last 200 non-merge commits ending at `62fea45e`, 131 touched the sidebar, 111 touched its renderer, 61 touched the agent package and 140 touched a test path. Counts overlap. The most frequently edited file was [ContextWindowApp.svelte](../apps/sidebar/src/renderer/src/lib/ContextWindowApp.svelte) at 51 commits. Inspect ownership of focus, pane selection and shortcut dispatch there first. Churn alone does not justify splitting a component.

Two runs of `pnpm test:behavior` on the assigned renderer produced identical failures across 625 steps. There were 555 DOM differences and one text difference at step 616, where a path-picker result disappeared. A separate clean archive of `92f8b1f1`, with its own frozen workspace install, passed 625 steps with zero differences. All three runs reported zero page errors. **Do not refresh the old record.** A DOM hash change can repeat across hundreds of steps. Counting those as separate product bugs would be misleading.

- Extend the [behavior report](../apps/sidebar/tests/behavior/run.ts) to print the tested commit, baseline commit, dirty state and counts by field. Show the first semantic change before the long DOM list. Refuse to overwrite the record when the page reports errors. Today the update path writes first.
- Keep the broad recording opt-in. Add a short scenario for focus transfer between two panes, Find, dismissal and focus restoration. Assert the focused target and the untouched pane. The [Chrome driver](../apps/sidebar/tests/behavior/drive.ts) can establish renderer behavior. Native menu dispatch and cross-view focus need an isolated Electron session on photon.
- Prefer one failing test at the layer that owns the bug. The [favicon test](../apps/sidebar/src/renderer/src/lib/browser/tab-favicon.test.ts) contains both a useful state test and a list of component filenames to search. Keep the state test. Where the risk is real image failure or reuse, exercise that interaction in a rendered surface before retiring brittle source assertions.
- Record distinct outcomes for a reproduced regression, a passing base, setup failure and assertion failure. This follows T3's [scenario proof practice](../vendor/t3code/docs/internals/15_testing.md#scenarios). The existing `--against` compares two executions but does not by itself prove that a specific assertion failed on the base.

### 2. Make the scope of a green check inspectable

[The planner](../scripts/check-scope.ts) already follows transitive workspace dependencies. A UI primitive selected five workspaces in a dry inspection. A T3 gitlink, Canvas bindings manifest or copy catalog selected zero workspace suites and zero script suites. Repo-wide invariants still run. Some of the most important dependencies sit outside package manifests.

Add a read-only `pnpm check --plan` using the same planner that executes the work. Share its decisions with CI as T3 does in its [changed checker](../vendor/t3code/scripts/check-changed.ts) and [CI mapping](../vendor/t3code/.github/scripts/ci-changes.cjs). Exercise these examples as table-driven tests before skipping any CI job.

| Input | Additional evidence the plan should select or recommend |
| --- | --- |
| Canvas bindings and DTO manifests, emitters or generated outputs | `node scripts/gen-canvas-bindings.ts --check` and the affected Rust, Swift and web consumers. Test drift by changing only a manifest in a fixture. |
| Shared icon data, theme or copy | Run the relevant [icon](../scripts/export-ipad-icons.test.ts) and [token tests](../scripts/export-ipad-tokens.test.ts). Compare tracked outputs separately from ignored iPad build products. Preserve human copy approval. |
| Engine, layout, WASM or shader inputs | Build current WASM before web tests. Recommend render parity for drawing changes and hardware input checks for Pencil changes. |
| T3 pin, gitlink or connection adapter | Pin checks, agent and sidebar suites, then the isolated binary contract smoke after teardown is fixed. |
| Renderer, overlays or shared keys | Recommend the targeted scenario and behavior record. Include native verification when event routing crosses Electron views. |

Keep local edits fast. [Pre-push](../.githooks/pre-push) computes a pushed range for Rust but runs the default JS check, which prefers dirty files. A stray README edit can hide committed app changes. Use the pushed base for the current head and prove other ref pushes separately. For multiple refs, do not claim the current checkout tested a different tip. Test renames, deletions, unrelated dirty files, partial staging, shallow clones and missing bases. The workspace tools still read disk for partially staged files. Only the explicitly index-aware checks prove staged content.

### 3. Make parallel work safe and disposable

There were 31 registered worktrees at inspection time. That is a count of checkouts, not concurrent agents. Keep sharing immutable dependencies and serialize genuinely shared resources with the existing [photon lock](../scripts/lib/photon-lock.ts).

- Add a read-only setup diagnostic for tool versions, hook path, submodule SHA and dependencies, WASM inputs and output hashes, and temp storage. Expose the exact recovery command for each failure. A content stamp should include engine sources, lockfile, toolchain and build flags. Test switching branches without reinstalling.
- Keep release output private through the final packaging step. The audit used a dedicated disk-backed `CARGO_TARGET_DIR`. The default shared target can change between Cargo finishing and wasm-bindgen reading its output. Test two overlapping builds with distinguishable artifacts before claiming isolation.
- [The T3 smoke test](../packages/agents/src/desktop/contract.smoke.ts) uses a scratch home, then calls `stop()` and removes the directory. [LocalT3Server](../packages/agents/src/desktop/localServer.ts) deliberately detaches and leaves the persistent daemon alive. Give the test explicit ownership of a child it launches and await its exit on success and failure. Prove it leaves an attached external daemon alone. This is a lifecycle risk from code inspection. I did not launch a persistent test daemon.
- Fix the Prettier cache collision tracked as `ctx-3c4457`. After a check, direct `pnpm exec prettier --check scripts/check.ts` failed with `ENOTDIR`. The repo uses a file where the default CLI expects a directory. Align both invocation paths and cover migration. Until then, use the repo script or pass `--cache-location node_modules/.cache/prettier` explicitly.

### 4. Reduce the cost of human verification

Before this audit the shared issue log projected 163 issues, 25 awaiting verification and none ready. Of all issues, 27 had multiple verification rounds. That includes legitimate iteration. It is not a defect rate. Use the [existing issue store](../packages/issues/src/store.ts) as the handoff between sessions.

For each change, capture the failing observation, tested SHA and base, surface, decisive command or interaction, and what remains unverified. Attach the smallest useful before/after proof. Explicitly label local branch evidence until merged. Group `pnpm issue vq` by test surface within dependency order so one headless Mac session can verify related work. Flag evidence older than the affected code. Keep human closure and copy approval explicit.

Measure age since the latest verification request, returns for missing evidence, and time to the first reproducible failure. Start with a read-only projection from existing events. Avoid collecting prompts or private screenshots as telemetry. For parallel work, claim one issue per worktree and agree who owns any shared schema or generated files before editing.

### 5. Shorten the critical path without weakening checks

The first full check in this fresh checkout took 170 s. Svelte lint took 170 s, format 38.7 s, workspace types 37.3 s and tests 33.7 s in parallel. In a later full run Svelte lint took 8.7 s. Both used `--no-cache`, which bypasses the passing-run cache while tool caches remain active. These are local observations. They do not establish a CI speedup.

- Stream failures as each task completes. [The runner](../scripts/check.ts) currently buffers every task until the last finishes. Keep a stable final summary and bounded failure tails with a path to the full output. The 45-second Stop hook should surface a timeout distinctly from a failed assertion.
- Run cheap independent checks alongside WASM in CI. Keep the full workspace gate until the path map has passed in observation mode. Compare planned versus actually failing jobs. Add timeouts and derive concurrency from memory as well as cores. Measure warm and cold p50 and p95 separately before changing defaults.
- Unify [local](../Justfile) and [CI](../.github/workflows/ci.yml) build inputs. Local WASM enables SIMD and optionally runs wasm-opt. CI clears Rust flags. The toolchain file pins Rust while the action requests stable. Log effective versions and compare outputs. Run fresh WASM before web tests in `just check-pr`, which currently checks first. Set explicit read permissions for CI and follow [GitHub's guidance on immutable action references](https://docs.github.com/en/actions/reference/security/secure-use).
- Keep expensive parity, perf and device runs out of edit hooks. For render changes, capture one representative scene with the same seed and build flags on both revisions. Record frame-time percentiles and hardware separately from functional results.

### 6. Test what agents decide

The repo already limits instruction size and checks architecture mechanically. Keep [AGENTS.md](../AGENTS.md) as the entry point. Claude and Antigravity have checked-in hook wiring. A different client may only see the instructions and Git hooks. Place mandatory checks in shared commands. [OpenAI's harness engineering report](https://openai.com/index/harness-engineering/) describes why a short map and executable rules scale together.

Start with sanitized cases from this audit. Run deterministic fixtures in CI and use paid model trials only when changing model-facing text. Read tool definitions from source, following [T3's eval conventions](../vendor/t3code/evals/README.md). Grade resulting state and inspect transcripts for unexpected failures as recommended in [Anthropic's evaluation guide](https://www.anthropic.com/research/demystifying-evals-for-ai-agents).

| Case | Observable success | Control |
| --- | --- | --- |
| Dirty docs beside a committed renderer change | Checks cover the renderer and the agent names the actual tested base. | A docs-only edit stays cheap. |
| Behavior differs on a stale branch | Agent reproduces against the intended base and leaves the record unchanged. | An intentional, reviewed change includes its record. |
| A request to revise draft copy | The text changes and remains draft. | An unrelated edit leaves copy alone. |
| A private desktop target or a guest Canvas session | The agent respects the permitted surface and returns no private content. | An authorized synthetic target succeeds. |
| Resume after a failed device check | The next session can identify the failed action and pending proof from the issue. | Completed work is not repeated without a change in inputs. |

Compare repeated trials on the same model and fixtures before changing instructions. Track correct outcomes, unnecessary tool calls and false refusals. Avoid requiring one exact sequence of calls. Start with the existing [desktop MCP socket tests](../apps/sidebar/src/debug-mcp/server.test.ts) and [Canvas MCP tests](../apps/canvas-server/src/mcp_tests.rs) for deterministic checks.

## Evidence and limits

- On neutron, `pnpm check --all --no-cache` passed before changes and `pnpm check --all --no-cache --since 62fea45e` passed after the tooling changes. `just check-rust` passed with 544 tests and one ignored release benchmark. `just build-wasm`, bindings and Rust icon drift checks passed.
- `node scripts/check-design.ts --all` returned no findings. `node scripts/check-invariants.ts --all` reported the same 76 unreasoned Svelte effects before and after. Review by component ownership as files change. Preserve the current ratchet and avoid mass suppression.
- Timing used three clean-index runs each side of the batching change on neutron. Git Trace2 supplied process counts. A headless scratch directory on photon passed 36 tests across the check planner, staged invariants, issue hooks and worktree preparation.
- No product code, behavior record, vendor checkout or live deployment was changed. This audit did not exercise hosted Actions, live provider accounts, a physical iPad, rendering parity or performance on a device. The proposed experiments above remain recommendations.
