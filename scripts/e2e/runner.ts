import { launchChromeSession } from "./cdp.ts";
import { type IsolatedStack } from "./harness.ts";
import {
  type CdpSession,
  type Mode,
  type PageLaunchOpts,
  type TestCase,
  type TestContext,
  type TestOutcome,
  type Tier,
} from "./types.ts";

export interface ManifestThresholds<F extends string> {
  features: readonly F[];
  minTier1: number;
  minTier2: number;
  minTier3: number;
  minTier4: number;
  requireTier3PerFeature?: boolean;
}

export interface ManifestSummary {
  total: number;
  byTier: Record<Tier, number>;
  smokeCount: number;
}

function checkUniqueIds<F extends string>(tests: readonly TestCase<F>[]): void {
  const seen = new Set<string>();
  for (const tc of tests) {
    if (seen.has(tc.id)) throw new Error(`Duplicate test ID in manifest: ${tc.id}`);
    seen.add(tc.id);
  }
}

function tallyManifest<F extends string>(
  tests: readonly TestCase<F>[],
): {
  byTier: Record<Tier, number>;
  t1: Map<F, number>;
  t2: Map<F, number>;
  t3Features: Set<F>;
  smokeCount: number;
} {
  const byTier: Record<Tier, number> = { 1: 0, 2: 0, 3: 0, 4: 0 };
  const t1 = new Map<F, number>();
  const t2 = new Map<F, number>();
  const t3Features = new Set<F>();
  let smokeCount = 0;

  for (const tc of tests) {
    byTier[tc.tier] += 1;
    if (tc.smoke) smokeCount += 1;
    if (tc.tier === 3) {
      for (const f of tc.features) t3Features.add(f);
      continue;
    }
    const target = tc.tier === 1 ? t1 : tc.tier === 2 ? t2 : null;
    if (!target) continue;
    for (const f of tc.features) target.set(f, (target.get(f) ?? 0) + 1);
  }
  return { byTier, t1, t2, t3Features, smokeCount };
}

export function validateTestManifest<F extends string>(
  tests: readonly TestCase<F>[],
  thresholds: ManifestThresholds<F>,
): ManifestSummary {
  checkUniqueIds(tests);
  const { byTier, t1, t2, t3Features, smokeCount } = tallyManifest(tests);
  for (const f of thresholds.features) {
    if ((t1.get(f) ?? 0) < thresholds.minTier1) throw new Error(`Tier 1 coverage < ${thresholds.minTier1} for ${f}`);
    if ((t2.get(f) ?? 0) < thresholds.minTier2) throw new Error(`Tier 2 coverage < ${thresholds.minTier2} for ${f}`);
    if (thresholds.requireTier3PerFeature && !t3Features.has(f)) {
      throw new Error(`Tier 3 missing coverage for ${f}`);
    }
  }
  if (byTier[3] < thresholds.minTier3) throw new Error(`Tier 3 coverage < ${thresholds.minTier3}: ${byTier[3]}`);
  if (byTier[4] < thresholds.minTier4) throw new Error(`Tier 4 coverage < ${thresholds.minTier4}: ${byTier[4]}`);
  return { total: tests.length, byTier, smokeCount };
}

export function printSuiteSummary<F extends string>(opts: {
  label: string;
  features: readonly F[];
  outcomes: readonly TestOutcome<F>[];
  screenshots: readonly string[];
  showManifestIds?: boolean;
}): void {
  const { label, features, outcomes, screenshots, showManifestIds } = opts;
  console.log(`\n=== ${label} Summary by Tier ===`);
  for (const tier of [1, 2, 3, 4] as const) {
    const sub = outcomes.filter((o) => o.tier === tier);
    const p = sub.filter((o) => o.status === "passed").length;
    const f = sub.filter((o) => o.status === "failed").length;
    const m = sub.filter((o) => o.status === "manifest").length;
    console.log(`Tier ${tier}: total=${sub.length} passed=${p} failed=${f} manifest=${m}`);
  }
  console.log(`\n=== ${label} Summary by Feature ===`);
  for (const feat of features) {
    const sub = outcomes.filter((o) => o.features.includes(feat));
    const p = sub.filter((o) => o.status === "passed").length;
    const f = sub.filter((o) => o.status === "failed").length;
    const m = sub.filter((o) => o.status === "manifest").length;
    console.log(
      `${feat.padEnd(4)} total=${String(sub.length).padEnd(3)} passed=${String(p).padEnd(3)} failed=${String(f).padEnd(3)} manifest=${m}`,
    );
  }
  if (showManifestIds) {
    const manifestIds = outcomes.filter((o) => o.status === "manifest").map((o) => o.id);
    if (manifestIds.length > 0) {
      console.log(`\nManifest-verified (--mode=smoke unmerged): ${manifestIds.length} [${manifestIds.join(", ")}]`);
    }
  }
  if (screenshots.length > 0) {
    console.log(`\nSaved screenshots (${screenshots.length}):`);
    for (const s of screenshots) console.log(`  ${s}`);
  }
}

export function parseTierArg(val: string): Tier {
  if (val === "1" || val === "2" || val === "3" || val === "4") return Number(val) as Tier;
  throw new Error(`Invalid --tier=${val}; expected 1|2|3|4`);
}

export function selectSuiteTests<F extends string>(
  tests: readonly TestCase<F>[],
  filter: { tier: Tier | null; feature: F | null },
): TestCase<F>[] {
  return tests.filter((tc) => {
    if (filter.tier !== null && tc.tier !== filter.tier) return false;
    if (filter.feature !== null && !tc.features.includes(filter.feature)) return false;
    return true;
  });
}

export async function runSingleTest<F extends string>(
  tc: TestCase<F>,
  ctx: TestContext,
  idPad = 10,
): Promise<TestOutcome<F>> {
  if (ctx.mode === "smoke" && !tc.smoke) {
    return { id: tc.id, tier: tc.tier, features: tc.features, status: "manifest", ms: 0 };
  }
  const t0 = performance.now();
  try {
    await tc.run(ctx);
    const ms = Math.round(performance.now() - t0);
    console.log(`PASS  ${tc.id.padEnd(idPad)} (${ms}ms) ${tc.title}`);
    return { id: tc.id, tier: tc.tier, features: tc.features, status: "passed", ms };
  } catch (err) {
    const ms = Math.round(performance.now() - t0);
    const error = err instanceof Error ? err.message : String(err);
    console.error(`FAIL  ${tc.id.padEnd(idPad)} (${ms}ms) ${tc.title}\n      -> ${error}`);
    return { id: tc.id, tier: tc.tier, features: tc.features, status: "failed", ms, error };
  }
}

export function createTrackedOpener(
  activeSessions: Set<CdpSession>,
  webUrl: string,
  warmup?: (openRaw: (opts?: PageLaunchOpts) => Promise<CdpSession>) => Promise<void>,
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
  if (!warmup) return openRaw;
  return async (pageOpts: PageLaunchOpts = {}): Promise<CdpSession> => {
    if (!warmed) {
      warmed = true;
      warmupPromise = warmup(openRaw);
    }
    await warmupPromise;
    return openRaw(pageOpts);
  };
}

export function installSignalHandlers(activeSessions: Set<CdpSession>, stack: IsolatedStack): () => void {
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

export function buildTestContext(params: {
  mode: Mode;
  screenshotsDir: string;
  repoRoot: string;
  stack: IsolatedStack;
  savedScreenshots: string[];
  openPage: (opts?: PageLaunchOpts) => Promise<CdpSession>;
}): TestContext {
  const { mode, screenshotsDir, repoRoot, stack, savedScreenshots, openPage } = params;
  return {
    mode,
    repoRoot,
    ownerUrl: stack.ownerUrl,
    guestUrl: stack.guestUrl,
    webUrl: stack.webUrl,
    originSecret: stack.secrets.originSecret,
    shareSeedB64: stack.secrets.shareSeedB64,
    sharePubKeyB64: stack.secrets.sharePubKeyB64,
    screenshotsDir,
    savedScreenshots,
    openPage,
    restartServer: stack.restartServer,
    runCargoTest: stack.runCargoTest,
  };
}
