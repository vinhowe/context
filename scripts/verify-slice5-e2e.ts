import { rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { startIsolatedStack } from "./e2e/harness.ts";
import { openBoardPage } from "./e2e/page-ops.ts";
import {
  buildTestContext,
  createTrackedOpener,
  installSignalHandlers,
  parseTierArg,
  runSingleTest,
  selectSuiteTests,
} from "./e2e/runner.ts";
import { type CdpSession, type Mode, type Tier } from "./e2e/types.ts";
import { printSlice5Summary, SLICE5_TESTS, type Slice5Outcome, validateSlice5Manifest } from "./e2e-slice5/registry.ts";
import { isSlice5FeatureId, type Slice5FeatureId } from "./e2e-slice5/types.ts";

interface CliOptions {
  mode: Mode;
  tier: Tier | null;
  feature: Slice5FeatureId | null;
  screenshotsDir: string;
  explicitShotsDir: boolean;
  keepArtifacts: boolean;
  manifestOnly: boolean;
}

function parseFeature(val: string): Slice5FeatureId {
  if (isSlice5FeatureId(val)) return val;
  throw new Error(`Invalid --feature=${val}; expected F1..F13`);
}

function applyCliArg(opts: CliOptions, arg: string, repoRoot: string): void {
  if (arg === "--mode=smoke") opts.mode = "smoke";
  else if (arg === "--mode=full") opts.mode = "full";
  else if (arg === "--manifest-only") opts.manifestOnly = true;
  else if (arg === "--keep-artifacts") opts.keepArtifacts = true;
  else if (arg.startsWith("--tier=")) opts.tier = parseTierArg(arg.slice(7));
  else if (arg.startsWith("--feature=")) opts.feature = parseFeature(arg.slice(10));
  else if (arg.startsWith("--screenshots-dir=")) {
    opts.screenshotsDir = resolve(arg.slice(18));
    opts.explicitShotsDir = true;
  } else {
    throw new Error(`Unknown CLI argument: ${arg} (root=${repoRoot})`);
  }
}

function parseCliArgs(argv: readonly string[], repoRoot: string): CliOptions {
  const opts: CliOptions = {
    mode: "full",
    tier: null,
    feature: null,
    screenshotsDir: join(repoRoot, `node_modules/.cache/slice5-e2e-shots-${process.pid}`),
    explicitShotsDir: false,
    keepArtifacts: false,
    manifestOnly: false,
  };
  for (const arg of argv) applyCliArg(opts, arg, repoRoot);
  return opts;
}

async function main(): Promise<void> {
  const repoRoot = resolve(import.meta.dirname, "..");
  const opts = parseCliArgs(process.argv.slice(2), repoRoot);
  const manifest = validateSlice5Manifest(SLICE5_TESTS);
  console.log(
    `[slice5-e2e] manifest ok: total=${manifest.total} (T1=${manifest.byTier[1]}, T2=${manifest.byTier[2]}, T3=${manifest.byTier[3]}, T4=${manifest.byTier[4]}, smoke=${manifest.smokeCount}) mode=${opts.mode}`,
  );
  if (opts.manifestOnly) return;

  const selected = selectSuiteTests(SLICE5_TESTS, opts);
  const stack = await startIsolatedStack(repoRoot, opts.keepArtifacts);
  const activeSessions = new Set<CdpSession>();
  const savedScreenshots: string[] = [];
  const detachSignals = installSignalHandlers(activeSessions, stack);
  const openPage = createTrackedOpener(activeSessions, stack.webUrl);
  const ctx = buildTestContext({
    mode: opts.mode,
    screenshotsDir: opts.screenshotsDir,
    repoRoot,
    stack,
    savedScreenshots,
    openPage,
  });

  const outcomes: Slice5Outcome[] = [];
  try {
    const warm = await openBoardPage(ctx, `slice5-warmup-${Date.now()}`, { waitForFonts: true });
    await warm.close();
    for (const tc of selected) outcomes.push(await runSingleTest(tc, ctx, 11));
  } finally {
    detachSignals();
    await Promise.allSettled([...activeSessions].map((s) => s.close()));
    await stack.stop();
    if (!opts.keepArtifacts && !opts.explicitShotsDir) rmSync(opts.screenshotsDir, { recursive: true, force: true });
  }
  printSlice5Summary(outcomes, savedScreenshots);
  const failed = outcomes.filter((o) => o.status === "failed").length;
  process.exit(failed === 0 ? 0 : 1);
}

await main();
