import { resolve } from "node:path";
import { launchChromeSession, waitForCanvasBoot } from "./e2e-cdp.ts";
import { type IsolatedStack, startIsolatedStack } from "./e2e-harness.ts";
import { createCardViaToolbar } from "./e2e-page-ops.ts";
import { ALL_TESTS, printSummary, validateManifest } from "./e2e-registry.ts";
import {
  ALL_FEATURES,
  type CdpSession,
  type FeatureId,
  type Mode,
  type PageLaunchOpts,
  type TestCase,
  type TestContext,
  type TestOutcome,
  type Tier,
} from "./e2e-types.ts";

interface CliOptions {
  mode: Mode;
  tier: Tier | null;
  feature: FeatureId | null;
  screenshotsDir: string;
  keepArtifacts: boolean;
}

function parseTier(val: string): Tier {
  if (val === "1" || val === "2" || val === "3" || val === "4") return Number(val) as Tier;
  throw new Error(`Invalid --tier=${val}; expected 1|2|3|4`);
}

function parseFeature(val: string): FeatureId {
  if ((ALL_FEATURES as readonly string[]).includes(val)) return val as FeatureId;
  throw new Error(`Invalid --feature=${val}; expected F2..F20`);
}

function parseCliArgs(argv: readonly string[]): CliOptions {
  const opts: CliOptions = {
    mode: "full",
    tier: null,
    feature: null,
    screenshotsDir: `/tmp/canvas-e2e-shots-${process.pid}`,
    keepArtifacts: false,
  };
  for (const arg of argv) {
    if (arg === "--mode=smoke") opts.mode = "smoke";
    else if (arg === "--mode=full") opts.mode = "full";
    else if (arg.startsWith("--tier=")) opts.tier = parseTier(arg.slice(7));
    else if (arg.startsWith("--feature=")) opts.feature = parseFeature(arg.slice(10));
    else if (arg.startsWith("--screenshots-dir=")) opts.screenshotsDir = resolve(arg.slice(18));
    else if (arg === "--keep-artifacts") opts.keepArtifacts = true;
    else throw new Error(`Unknown CLI argument: ${arg}`);
  }
  return opts;
}

function selectTests(opts: CliOptions): TestCase[] {
  return ALL_TESTS.filter((tc) => {
    if (opts.tier !== null && tc.tier !== opts.tier) return false;
    if (opts.feature !== null && !tc.features.includes(opts.feature)) return false;
    return true;
  });
}

async function runSingleTest(tc: TestCase, ctx: TestContext): Promise<TestOutcome> {
  if (ctx.mode === "smoke" && !tc.smoke) {
    return { id: tc.id, tier: tc.tier, features: tc.features, status: "manifest", ms: 0 };
  }
  const t0 = performance.now();
  try {
    await tc.run(ctx);
    const ms = Math.round(performance.now() - t0);
    console.log(`PASS  ${tc.id.padEnd(10)} (${ms}ms) ${tc.title}`);
    return { id: tc.id, tier: tc.tier, features: tc.features, status: "passed", ms };
  } catch (err) {
    const ms = Math.round(performance.now() - t0);
    const error = err instanceof Error ? err.message : String(err);
    console.error(`FAIL  ${tc.id.padEnd(10)} (${ms}ms) ${tc.title}\n      -> ${error}`);
    return { id: tc.id, tier: tc.tier, features: tc.features, status: "failed", ms, error };
  }
}

async function warmupBrowserStack(
  openRaw: (opts?: PageLaunchOpts) => Promise<CdpSession>,
  webUrl: string,
): Promise<void> {
  const warm = await openRaw({ url: `${webUrl}/?board=e2e-warmup-${Date.now()}` });
  try {
    await waitForCanvasBoot(warm, 25_000);
    await createCardViaToolbar(warm, "Warmup");
  } finally {
    await warm.close();
  }
}

function createTrackedOpener(
  activeSessions: Set<CdpSession>,
  webUrl: string,
): (pageOpts?: PageLaunchOpts) => Promise<CdpSession> {
  let warmed = false;
  let warmupPromise: Promise<void> | null = null;
  const openRaw = async (pageOpts: PageLaunchOpts = {}): Promise<CdpSession> => {
    const cdp = await launchChromeSession({ ...pageOpts, url: pageOpts.url ?? `${webUrl}/?board=home` });
    activeSessions.add(cdp);
    const origClose = cdp.close;
    cdp.close = async () => {
      activeSessions.delete(cdp);
      await origClose();
    };
    return cdp;
  };
  return async (pageOpts: PageLaunchOpts = {}): Promise<CdpSession> => {
    if (!warmed) {
      warmed = true;
      warmupPromise = warmupBrowserStack(openRaw, webUrl);
    }
    await warmupPromise;
    return openRaw(pageOpts);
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
  const opts = parseCliArgs(process.argv.slice(2));
  const manifest = validateManifest(ALL_TESTS);
  console.log(
    `[e2e] manifest ok: total=${manifest.total} (T1=${manifest.byTier[1]}, T2=${manifest.byTier[2]}, T3=${manifest.byTier[3]}, T4=${manifest.byTier[4]}, smoke=${manifest.smokeCount}) mode=${opts.mode}`,
  );

  const selected = selectTests(opts);
  const repoRoot = resolve(import.meta.dirname, "..");
  const stack = await startIsolatedStack(repoRoot, opts.keepArtifacts);
  const activeSessions = new Set<CdpSession>();
  const savedScreenshots: string[] = [];
  const detachSignals = installSignalHandlers(activeSessions, stack);
  const ctx = buildTestContext({ opts, repoRoot, stack, activeSessions, savedScreenshots });

  const outcomes: TestOutcome[] = [];
  try {
    for (const tc of selected) {
      outcomes.push(await runSingleTest(tc, ctx));
    }
  } finally {
    detachSignals();
    await Promise.allSettled([...activeSessions].map((s) => s.close()));
    await stack.stop();
  }

  printSummary(outcomes, savedScreenshots);
  const failed = outcomes.filter((o) => o.status === "failed").length;
  process.exit(failed === 0 ? 0 : 1);
}

await main();
