import { rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { launchChromeSession } from "./e2e-cdp.ts";
import { type IsolatedStack, startIsolatedStack } from "./e2e-harness.ts";
import { openSlice5Board } from "./e2e-slice5/inspect.ts";
import { printSlice5Summary, SLICE5_TESTS, type Slice5Outcome, validateSlice5Manifest } from "./e2e-slice5/registry.ts";
import { isSlice5FeatureId, type Slice5FeatureId, type Slice5TestCase } from "./e2e-slice5/types.ts";
import { type CdpSession, type Mode, type PageLaunchOpts, type TestContext, type Tier } from "./e2e-types.ts";

interface CliOptions {
  mode: Mode;
  tier: Tier | null;
  feature: Slice5FeatureId | null;
  screenshotsDir: string;
  explicitShotsDir: boolean;
  keepArtifacts: boolean;
  manifestOnly: boolean;
}

function parseTier(val: string): Tier {
  if (val === "1" || val === "2" || val === "3" || val === "4") return Number(val) as Tier;
  throw new Error(`Invalid --tier=${val}; expected 1|2|3|4`);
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
  else if (arg.startsWith("--tier=")) opts.tier = parseTier(arg.slice(7));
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

function selectTests(opts: CliOptions): Slice5TestCase[] {
  return SLICE5_TESTS.filter((tc) => {
    if (opts.tier !== null && tc.tier !== opts.tier) return false;
    if (opts.feature !== null && !tc.features.includes(opts.feature)) return false;
    return true;
  });
}

async function runSingleTest(tc: Slice5TestCase, ctx: TestContext): Promise<Slice5Outcome> {
  if (ctx.mode === "smoke" && !tc.smoke) {
    return { id: tc.id, tier: tc.tier, features: tc.features, status: "manifest", ms: 0 };
  }
  const t0 = performance.now();
  try {
    await tc.run(ctx);
    const ms = Math.round(performance.now() - t0);
    console.log(`PASS  ${tc.id.padEnd(11)} (${ms}ms) ${tc.title}`);
    return { id: tc.id, tier: tc.tier, features: tc.features, status: "passed", ms };
  } catch (err) {
    const ms = Math.round(performance.now() - t0);
    const error = err instanceof Error ? err.message : String(err);
    console.error(`FAIL  ${tc.id.padEnd(11)} (${ms}ms) ${tc.title}\n      -> ${error}`);
    return { id: tc.id, tier: tc.tier, features: tc.features, status: "failed", ms, error };
  }
}

function createTrackedOpener(
  activeSessions: Set<CdpSession>,
  webUrl: string,
): (pageOpts?: PageLaunchOpts) => Promise<CdpSession> {
  return async (pageOpts: PageLaunchOpts = {}): Promise<CdpSession> => {
    const cdp = await launchChromeSession({ ...pageOpts, url: pageOpts.url ?? `${webUrl}/?board=home` });
    activeSessions.add(cdp);
    const origClose = cdp.close;
    cdp.close = async () => {
      activeSessions.delete(cdp);
      await origClose();
    };
    return cdp;
  };
}

function installSignalHandlers(activeSessions: Set<CdpSession>, stack: IsolatedStack): () => void {
  let cleaning = false;
  const cleanupAndExit = async (code: number): Promise<void> => {
    if (cleaning) return;
    cleaning = true;
    await Promise.allSettled([...activeSessions].map((s) => s.close()));
    await Promise.allSettled([stack.stop()]);
    process.exit(code);
  };
  const onSigInt = (): void => void cleanupAndExit(130);
  const onSigTerm = (): void => void cleanupAndExit(143);
  process.on("SIGINT", onSigInt);
  process.on("SIGTERM", onSigTerm);
  return () => {
    process.off("SIGINT", onSigInt);
    process.off("SIGTERM", onSigTerm);
  };
}

function buildTestContext(params: {
  opts: CliOptions;
  repoRoot: string;
  stack: IsolatedStack;
  activeSessions: Set<CdpSession>;
  savedScreenshots: string[];
}): TestContext {
  const { opts, repoRoot, stack, activeSessions, savedScreenshots } = params;
  return {
    mode: opts.mode,
    repoRoot,
    ownerUrl: stack.ownerUrl,
    guestUrl: stack.guestUrl,
    webUrl: stack.webUrl,
    originSecret: stack.secrets.originSecret,
    shareSeedB64: stack.secrets.shareSeedB64,
    sharePubKeyB64: stack.secrets.sharePubKeyB64,
    screenshotsDir: opts.screenshotsDir,
    savedScreenshots,
    openPage: createTrackedOpener(activeSessions, stack.webUrl),
    restartServer: stack.restartServer,
    runCargoTest: stack.runCargoTest,
  };
}

async function main(): Promise<void> {
  const repoRoot = resolve(import.meta.dirname, "..");
  const opts = parseCliArgs(process.argv.slice(2), repoRoot);
  const manifest = validateSlice5Manifest(SLICE5_TESTS);
  console.log(
    `[slice5-e2e] manifest ok: total=${manifest.total} (T1=${manifest.byTier[1]}, T2=${manifest.byTier[2]}, T3=${manifest.byTier[3]}, T4=${manifest.byTier[4]}, smoke=${manifest.smokeCount}) mode=${opts.mode}`,
  );
  if (opts.manifestOnly) return;

  const selected = selectTests(opts);
  const stack = await startIsolatedStack(repoRoot, opts.keepArtifacts);
  const activeSessions = new Set<CdpSession>();
  const savedScreenshots: string[] = [];
  const detachSignals = installSignalHandlers(activeSessions, stack);
  const ctx = buildTestContext({ opts, repoRoot, stack, activeSessions, savedScreenshots });

  const outcomes: Slice5Outcome[] = [];
  try {
    const warm = await openSlice5Board(ctx, `slice5-warmup-${Date.now()}`);
    await warm.close();
    for (const tc of selected) outcomes.push(await runSingleTest(tc, ctx));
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
