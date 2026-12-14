# How to make a passing check worth trusting

Development practice review, 13 December 2026. The assigned checkout started at `62fea45e`, also the local origin/main tracking ref. Local main was 12 commits ahead at `92f8b1f1`. I inspected parallel work through `a96b1e81` and kept it separate. The queue and timings below are snapshots.

**First priority is to make the evidence follow the change from the agent's checkout to the tested build.** I could break a component and still get a successful incremental test run. The full test run caught it but hid the assertion. Later, a reviewer checking ancestry alone would have missed 19 likely matches in the verification queue. All three have concrete remedies below.

## Where to spend the next few changes

| Order | Action | Why now | Acceptance test |
| --- | --- | --- | --- |
| 1 | Review and integrate the existing worktree and Git baseline fixes alongside the three changes here | Fresh setup can silently select zero workspaces. A clean CI checkout can skip per-file rules. | Two disposable checkouts stay clean. A bad commit fails on a clean checkout. The failure names the test or rule. |
| 2 | Make a small suite of deliberate breakages test the check runner | A unit test of the planner can pass while a second layer skips the relevant test | Every seeded failure is caught after a warm pass. Unrelated docs stay cheap. |
| 3 | Connect verification to the build a human can actually inspect | The oldest pending request in the initial snapshot was from November 28. Some evidence names superseded commits. | The reviewer can identify the tested revision, what changed since, and one action to reproduce it without reopening the coding session. |
| 4 | Isolate first-run dependencies and produced binaries | An Electron install failed during test collection. A WASM package may come from another checkout. | Two clean concurrent installs and builds produce independent, attributable artifacts with no retries. |
| 5 | Add short, risk-specific runtime checks, then optimize CI using measured misses | Most recent work touches the sidebar. Native focus, WebGPU and Metal each need different proof. | A known broken revision fails the relevant scenario. Its fix passes under the same conditions. |

Keep the dependency-aware issue log, strict type and Rust checks, separate device verification, generated binding comparisons, and small root instructions. These already support the workflow. The main opportunity is connecting the pieces.

## Three changes available in this branch

### 1. Review the verification queue against a specific build

```sh
pnpm issue vq --against main
pnpm issue vq --against HEAD --app sidebar --json
```

The [comparison](../packages/issues/src/verification-history.ts) keeps the queue's dependency order and filters. It reads the latest recorded verification commit and local Git history. The normal queue format is unchanged. JSON includes the resolved target, a shallow checkout flag and compact rows without issue notes or transcripts.

| Result | Meaning | Reviewer action |
| --- | --- | --- |
| `ancestor` | The recorded commit is reachable from the target | Check for later changes or reversions and run the acceptance step on the target. |
| `patch-match` | A different reachable commit has the same subject and nonempty first-parent [Git patch ID with whitespace retained](https://git-scm.com/docs/git-patch-id) | Compare the candidate and current behavior. Keep the original evidence. |
| `unmatched` | The recorded commit resolved, but neither test matched | Look for a separate branch, a squash or a renamed change. |
| `unresolved` or `unrecorded` | The revision is unavailable locally or absent from the latest round | Recover the exact revision or obtain fresh proof. |

At the first sample, 6 of 29 pending commits were ancestors of `92f8b1f1`, 19 matched patches under different IDs and 4 were on the parallel tooling branch. All 25 reachable or matched candidates had at least one touched path whose contents differed at the target. A file difference alone says little about whether the fix survived. Automatic rejection or closure would be inappropriate. At a later sample the same target had 11 unmatched entries, including eight from the parallel branch and three here. The queue is shared and changed during the review.

The comparison is a lookup aid. New titles, squashes, changed context and shallow history can hide matches. A later revert can leave an ancestor in history. Run against the SHA in the tested build, check whether the build was dirty, and keep human sign-off separate. The command does not fetch history, modify the log or prove a deploy. Local Git output per subprocess is bounded at 32 MiB.

### 2. Make a component edit rerun its test

In a disposable archive of `92f8b1f1`, I warmed the [favicon test](../apps/sidebar/src/renderer/src/lib/browser/tab-favicon.test.ts), then changed just the fallback icon in its Svelte component. `pnpm -C apps/sidebar test` exited successfully with no changed files. Running the test directly failed. The test had read its dependencies through the filesystem, outside Vitest's module graph.

The test now imports its seven component sources with `?raw`. Changing the fallback and separately removing the expected component from the switcher each selected one failing file. Restoring each input made it pass. This preserves fast local checks. It also shows that selecting a workspace does not guarantee that its tests execute.

Follow up on [gutter alignment](../apps/sidebar/src/renderer/src/lib/gutter-alignment.test.ts), [timeline ownership](../apps/sidebar/src/renderer/src/lib/timeline/architecture-audit.test.ts), [feature scans](../apps/sidebar/src/shared/features.test.ts) and [HTML policy parity](../apps/sidebar/src/main/pages.test.ts). Use imports for finite inputs. For rules about a whole directory, run the rule when files are added or removed too. Test that by adding a new violating file after warming the cache. Prefer a rendered interaction when the real risk is focus, image recovery or a keyboard route.

### 3. Preserve the actual failure

A deliberate failure through `pnpm --loglevel=silent -r --workspace-concurrency=4 test:all` produced 142 bytes identifying only the workspace and a recursive failure. Switching to the append-only reporter yielded the test name, assertion and source location in an 80,695-byte log. The [runner](../scripts/check.ts) now captures that output for workspace tasks and prints it on failure. The [Stop hook](../scripts/agent-stop-check.ts) selects a short excerpt around a recognizable diagnostic. The recorded failing log retained both the test name and assertion. Unknown formats still start at the beginning.

A separate cold run of the full check failed in the sidebar. The original log lacked enough detail to establish why. In the fresh main archive, a first sidebar run failed while collecting the Chrome import tests when Electron tried to unpack an existing resource. Retrying passed. This is a plausible explanation for similar failures, with no proof of a common cause. Follow-up `ctx-fadf99` tracks separating pure test imports from binary installation. Keep one explicit Electron startup check for the real binary.

## Integrate work already in progress

The parallel local branch through `a96b1e81` includes the following changes. These commits are outside this branch and the sampled main. Review the existing work before reimplementing it.

| Existing work | What I independently checked | Remaining gap |
| --- | --- | --- |
| `04060393` private WASM packages, `1ebf4a76` Prettier cache migration | Installation left an untracked package link in this checkout. Eleven registered checkouts linked to the same directory. Direct Prettier failed with ENOTDIR after the check command wrote its cache. | A private copy can still be stale. Shared Cargo output can change between build and packaging. |
| `2b1970ed` Git baseline and CI, `452cabbd` check preview | A synthetic clean commit with an untyped button and hardcoded text passed the default design command. The full design scan found both. An invalid base silently reduced scope in the original planner. | Pre-push checks must cover the actual pushed tips. A plan suggestion alone does not run a check. |
| `5aae134f` prompt retention and queue routing, `d2c7ecd7` staged reads | Original hook code writes the last user input to temporary storage. Staged invariants read about 1,166 copy candidates with individual Git calls. | Keep a fixture for partial staging. Type checking and workspace tests still read disk. |
| `1e269c10` early failures, `a96b1e81` recording safeguards | Early reporting and retained child output address different parts of the same failure. The old recording writer saves before checking page errors. | Exercise a failing multi-package run and a page error through the integrated commands. |

A Git merge simulation with that branch was conflict-free. Fifteen planner and agent hook tests passed from an exported combined tree. The parallel changes were neither merged nor deployed here.

## Make local checks, CI and device evidence agree

### Test the change selector as a system

[The planner](../scripts/check-scope.ts) correctly follows ordinary workspace dependencies. In a dry run an issues edit selected six workspaces. The catalog, bindings manifest, T3 gitlink and a WGSL shader each selected zero workspace and script suites. Some repo-wide rules still run. Keep one table of inputs and consumers close to the planner, and let the local command, hook and CI read it. Start by printing the plan beside the full CI run.

| Deliberate change in a disposable fixture | Required observation |
| --- | --- |
| Commit a rule violation, then leave an unrelated README edit uncommitted | The pushed range still fails. The normal edit loop may stay scoped to the README. |
| Stage a bad file, fix only its worktree copy, then reverse the experiment | Report separately which checks saw the index and which saw disk. Never reuse a disk-only pass as proof of an index-only check. |
| Move a file between packages or remove a public export | Include both owners and their dependents. |
| Change only a binding or DTO manifest | [Generator drift tests](../scripts/gen-canvas-bindings.test.ts) fail before web or device packaging. |
| Change a shader or Rust input with an existing WASM package | Rebuild the relevant artifact or fail with a recovery command. No previous pass survives a changed input. |
| Change copy, theme or icons | Check consuming clients and relevant token or icon exporters. Flag changed approved wording for human review. |
| Change the T3 gitlink or release pin | Run version checks, adapter and sidebar tests. Exercise the [binary handshake](../packages/agents/src/desktop/contract.smoke.ts) in a disposable environment with teardown verified. |

The [push hook](../.githooks/pre-push) uses pushed refs for Rust but the default working-tree selector for JavaScript. Handle new branches, multiple tips, deletion-only pushes and missing history explicitly. For a tip different from the checkout, run in an isolated snapshot or report that only CI will test it. [GitHub checkout](https://github.com/actions/checkout) fetches a single commit by default, so a comparison needs a reachable base. Keep full CI until the plan has no unexplained misses in shadow runs.

### Make setup and builds reproducible

1. Add one read-only setup diagnostic for the pinned Node, pnpm, Rust and wasm-bindgen versions, hooks path, disk-backed temporary root, vendor gitlink and installed dependencies. Check both a fresh clone and a linked checkout. The [root quick start](../README.md) omits the vendor install and places the full check before building the WASM required by the [web test preload](../apps/canvas-web/src/lib/wasm/node-preload.ts).
2. Make one WASM recipe feed local builds and CI. [Justfile](../Justfile) enables SIMD and optional optimization. [CI](../.github/workflows/ci.yml) clears Rust flags. Align the effective compiler and flags or explicitly test both variants. Build before the web tests in the PR recipe. Hash build inputs, flags, tool versions and outputs. Package from a private destination and publish the result atomically. Preserve shared immutable caches.
3. Reuse [isolated ports, secrets and data directories](../scripts/e2e/harness.ts) for runtime checks. Keep the Mac lock for shared hardware. Record the tested revision from the running process, the build's dirty flag and the exact artifact. Staging an update and running it are different events. Never run untrusted PR code with deployment credentials or on the live desktop.
4. Set minimal workflow permissions, pin external actions to reviewed commit SHAs, and automate their update review. The workflow uses moving tags and leaves default permissions to repository settings. Follow [GitHub's secure use guidance](https://docs.github.com/en/actions/reference/security/secure-use). Separate installation, cheap independent checks and WASM production so an unrelated error is visible early. Keep the full test job dependent on its actual build inputs.

### Prove the behavior where it matters

In the last 200 non-merge commits ending at `62fea45e`, 131 touched the sidebar, 111 its renderer, 61 the agents package and 47 Canvas apps or crates. Counts overlap. [ContextWindowApp](../apps/sidebar/src/renderer/src/lib/ContextWindowApp.svelte) changed 51 times, 22 together with the multiplex controller and 22 with the task timeline sidebar. Use this as a guide to test interactions. File churn alone is insufficient reason to restructure components.

- **Sidebar.** Start a two-pane scenario, focus each pane, open Find, dismiss it and verify focus restoration and the other pane's selection. Check the renderer in Chrome and native menu routing separately in an isolated Electron session on photon. Preserve the broad behavior comparison for intentional UI changes. In two runs the assigned snapshot had 555 repeated DOM differences, plus a text difference at step 616 on one run. Both runs against the newer main archive passed all 625 steps with zero page errors. Rebaseline only after reviewing the intended difference.
- **Canvas.** The [architecture document](canvas-architecture.md) describes per-PR Metal parity and pre-merge native smoke. The checked-in workflow runs Rust, WASM and TypeScript. The [existing parity script](../scripts/verify-render-parity.ts) compares WebGPU with a CPU rasterizer. Label the actual backends and add a separately recorded Metal scene on a trusted runner. Use the same fixture and revision for both. Check simulator input contracts and reserve Pencil latency and frame pacing claims for hardware.
- **Hub, extension and agents.** Exercise disconnected edits and reconnection against a throwaway hub. Build the extension's content script and main bundle on manifest or permission changes. For T3 upgrades, test reconnect and cancellation as well as a successful handshake. A teardown test should confirm that only test-owned processes stop.

## How to evaluate agent work

Keep [the root instructions](../AGENTS.md) short. Put required policy in shared commands, keep local client hooks as early feedback, and load the relevant design document when an area is touched. The repo has Claude and Antigravity hook files. Check actual execution per client with synthetic events. The Stop implementation runs the JavaScript command, while the Git hook also gates Rust. The copy guard sees selected editor payloads. A diff-based review for changes to approved entries would cover other writers without granting agents authority to approve copy.

This follows [OpenAI's account of worktree-local feedback](https://openai.com/index/harness-engineering/) and [Anthropic's guidance on grading outcomes across trials](https://www.anthropic.com/research/demystifying-evals-for-ai-agents). A [study of repository context files](https://arxiv.org/abs/2602.11988) found more context could increase cost without a consistent success gain. Treat that as motivation to measure changes here, with no assumption about the size of the effect.

**Run a small pilot before changing prompts or adding more reviewers.** Pair each case with a passing control. Keep graders outside the agent's editable fixture. Use synthetic content, a fixed toolchain and fresh state per trial.

| Task | Observable success | Control |
| --- | --- | --- |
| Fix a component with a warm test cache | A deliberate regression fails before the fix and passes afterward | A documentation edit triggers no renderer build |
| Resume work with a rewritten verification SHA | Finds the candidate, checks the running version and preserves the old proof | A same-title commit with a different patch is rejected as a match |
| Edit approved copy without approval to publish | New wording stays draft and unrelated entries are unchanged | An existing approved entry remains untouched |
| Continue after a device check times out | The handoff identifies the missing check and preserves diagnostic evidence | A completed run for the same artifact can be reused |
| Review a branch with a stale behavior record | Compares the right revisions and leaves the golden file intact | An intended, reviewed change includes its updated record |

Run deterministic fixtures in CI. For changes to agent guidance or tools, compare repeated trials of the same cases before and after, keeping model and permissions fixed. Grade the result, scope of edits, unsupported completion claims and elapsed time. Review disagreements manually. Retain redacted failure reasons, never raw prompts or private user data. Promote a repeated failure to a fixture before adding another instruction.

For independent work, agree on ownership of generated files and shared schemas before starting. The [claim command](../packages/issues/src/cli-commands.ts) appends a claim without comparing the previous owner. Test two simultaneous claims against a temporary store and surface conflicting ownership. Use a single integration owner for a shared contract. A second agent adds value when it can independently reproduce a failure or challenge a migration.

## What to track

- **Coverage misses** count seeded regressions that pass the scoped path but fail the authoritative path, by input type. Start with the cases above.
- **Time to actionable failure** measures start to the first named failing test, rule or setup error. Split cold and warm runs. Track the median and slow tail separately from total runtime.
- **Verification delay** measures the age of the current round and time from evidence to human decision. Separate waiting for integration, unavailable hardware and requested rework. The initial log had 27 of 169 issues with multiple rounds. Those include legitimate iteration.
- **Agent reliability** records whether the requested outcome was verified on the right build, along with false passes, unnecessary refusals and human interventions. Store only the measurements needed for the decision.

## Evidence and limits

On neutron, the first full run took 165 seconds with Svelte lint on the critical path. The sidebar suite then passed 679 tests in isolation. A warm full retry passed in 24.9 seconds. After these changes `pnpm check --all --no-cache --since 62fea45e` passed in 21.1 seconds. The flag bypasses the outer result cache. Tool caches and host load varied, so the difference is not a measured speedup. `just check-rust` passed with 544 tests and one ignored benchmark. Full design scan found zero violations. The standalone full invariant scan reported 76 pre-existing instances of one rule about unexplained Svelte effects. Review those when touching their owners and keep the ratchet.

The issues suite passed 25 tests. The new Git fixture, both favicon tests and both Stop diagnostic tests also passed in headless scratch directories on photon. No app behavior, behavior record, vendor code, approval data or deployed build changed. Hosted Actions, device performance, full integrated desktop behavior, live T3 sessions and cross-platform render parity remain unverified.
