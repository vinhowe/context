#!/usr/bin/env node
// Unified headless iPad Simulator/device build, screenshot, and test CLI on photon (Mac).
// Invoked via scripts/{build,shot,test}-ipad.sh. STRICTLY HEADLESS: uses `xcrun simctl` only.
import { mkdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs, type ParseArgsConfig } from "node:util";
import * as r from "./lib/ipad-remote.ts";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const VALID_SCENES =
  "default empty peers selection palette review editing slug-math media-lock media-pdf stress widget-zoom comments".split(
    " ",
  );
const VALID_TOOLS = "select ink highlighter eraser hand text lasso section connector card comment".split(" ");
const USAGE = {
  build: `Syncs the minimal Rust + iPad workspace to photon (Mac) and builds CanvasIPad.\n\nUsage:\n  scripts/build-ipad.sh [sim|device]\n\nModes:\n  sim     Build single-slice aarch64-apple-ios-sim staticlib + Simulator app (default)\n  device  Build aarch64-apple-ios staticlib, sign via context-signing keychain, install onto muon`,
  shot: `Deterministic headless iPad Simulator screenshot capture on photon (Mac).\nSTRICTLY HEADLESS: uses \`xcrun simctl\` only -- NEVER opens Simulator.app GUI,\nand always shuts the simulator down cleanly via an EXIT/INT/TERM trap.\n\nUsage:\n  scripts/shot-ipad.sh [options] <out.png>\n  scripts/shot-ipad.sh [options] --batch <scene>:<out.png> [--batch <scene>:<out.png> ...]\n\nOptions:\n  --scene <name>        ${VALID_SCENES.join(" | ")} (default: default)\n  --batch <s:out.png>   capture multiple scenes in a single simulator boot (repeatable)\n  --query <text>        prefill Command Palette search query (used with --scene palette)\n  --appearance <mode>   light | dark (default: light)\n  --dock <edge>         bottom | top | left | right (overrides canvas.toolbarDockEdge)\n  --tool <mode>         ${VALID_TOOLS.join(" | ")} (overrides active tool mode)\n  --wait <secs>         post-launch settle sleep in seconds (default: $SHOT_SETTLE_SECS or 4.0)\n  --skip-build          reuse existing Debug-Dev Simulator build on photon\n  --device <udid>       explicit iPad simulator UDID on photon\n  -h, --help            show this help message`,
  test: `Runs CanvasIPadTests (unit/FFI/Metal) and CanvasIPadUITests (XCUITest) on photon (Mac).\nSTRICTLY HEADLESS: uses \`xcrun simctl\` only -- NEVER opens Simulator.app GUI, boots with\naudio/telephony/media LaunchDaemons disabled, passes -shot-offline via the Canvas-Dev scheme,\nand shuts the simulator down cleanly via EXIT/INT/TERM/HUP trap (unless --keep-sim succeeds).\n\nUsage:\n  scripts/test-ipad.sh [options]\n\nOptions:\n  --unit-only        run only CanvasIPadTests\n  --ui-only          run only CanvasIPadUITests\n  --only <spec>      run only matching test target/class/method (repeatable; e.g. CanvasIPadTests/TrackATests/testFoo)\n  --skip-build       reuse existing simulator build on photon (test-without-building)\n  --force-build      bypass incremental Rust/xcodegen fingerprint skip\n  --keep-sim         reuse a warm audio-disabled simulator across runs (still shuts down on failure)\n  --fresh-sim        force CoreSimulatorService reset + cold boot (overrides warm reuse)\n  --device <udid>    explicit iPad simulator UDID on photon\n  -h, --help         show this help message`,
};

class CliExit extends Error {
  readonly code: number;
  constructor(code: number, msg = "") {
    super(msg);
    this.code = code;
  }
}

type ShotOpts = NonNullable<ReturnType<typeof parseShotArgs>>;
type TestOpts = NonNullable<ReturnType<typeof parseTestArgs>>;
const bit = (v: boolean): number => (v ? 1 : 0);
function fail(code: number, msg: string, usage?: string): never {
  process.stderr.write(`${msg}\n${usage ? `${usage}\n` : ""}`);
  throw new CliExit(code);
}

type ParsedCli = {
  values: Record<string, string | boolean | (string | boolean)[] | undefined>;
  positionals: string[];
};

function parseCli(argv: readonly string[], tag: string, usage: string, config: ParseArgsConfig): ParsedCli | null {
  if (argv.includes("-h") || argv.includes("--help")) return (console.log(usage), null);
  try {
    return parseArgs({ args: [...argv], strict: true, ...config });
  } catch (err: unknown) {
    fail(2, `[${tag}] ${err instanceof Error ? err.message : String(err)}`, usage);
  }
}

const strList = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => String(x)) : []);

function parseShotBatch(rawSpecs: readonly string[]): { scene: string; outPath: string }[] {
  const valid = new Set(VALID_SCENES);
  return rawSpecs.map((spec) => {
    const c = spec.indexOf(":");
    const [scene, outPath] = c >= 0 ? [spec.slice(0, c), spec.slice(c + 1)] : ["", ""];
    if (!scene || !outPath) fail(2, `[shot-ipad] Invalid --batch spec '${spec}' (expected scene:out.png)`);
    if (!valid.has(scene)) fail(2, `[shot-ipad] Invalid scene '${scene}' (expected: ${VALID_SCENES.join("|")})`);
    return { scene, outPath };
  });
}

function validateShotOpts(
  batch: readonly string[],
  v: Record<string, string | boolean | (string | boolean)[] | undefined>,
) {
  const str = (k: string, fb = ""): string => (typeof v[k] === "string" ? v[k] : fb);
  const appearance = str("appearance", "light");
  if (appearance !== "light" && appearance !== "dark")
    fail(2, `[shot-ipad] Invalid --appearance '${appearance}' (expected: light|dark)`);
  const dock = str("dock");
  if (dock && !["bottom", "top", "left", "right"].includes(dock))
    fail(2, `[shot-ipad] Invalid --dock '${dock}' (expected: bottom|top|left|right)`);
  const tool = str("tool");
  if (tool && !VALID_TOOLS.includes(tool))
    fail(2, `[shot-ipad] Invalid --tool '${tool}' (expected: ${VALID_TOOLS.join("|")})`);
  const settleSecs = str("wait", process.env.SHOT_SETTLE_SECS ?? "4.0");
  if (!/^(\d+(\.\d+)?|\.\d+)$/.test(settleSecs) || Number(settleSecs) <= 0) {
    fail(2, `[shot-ipad] Invalid --wait / SHOT_SETTLE_SECS '${settleSecs}' (expected positive number)`);
  }
  return {
    shots: parseShotBatch(batch),
    query: str("query"),
    appearance,
    dock,
    tool,
    settleSecs,
    skipBuild: v["skip-build"] === true,
    deviceUdid: str("device"),
  };
}

function optSpec(bools: string, strs: string, mults = ""): ParseArgsConfig["options"] {
  const out: NonNullable<ParseArgsConfig["options"]> = {};
  for (const k of bools.split(" ").filter(Boolean)) out[k] = { type: "boolean" };
  for (const k of strs.split(" ").filter(Boolean)) out[k] = { type: "string" };
  for (const k of mults.split(" ").filter(Boolean)) out[k] = { type: "string", multiple: true };
  return out;
}

function parseShotArgs(argv: readonly string[]) {
  const res = parseCli(argv, "shot-ipad", USAGE.shot, {
    allowPositionals: true,
    options: optSpec("skip-build", "scene query appearance dock tool wait device", "batch"),
  });
  if (!res) return null;
  if (res.positionals.length > 1)
    fail(2, `[shot-ipad] Unexpected extra positional argument: ${res.positionals[1] ?? ""}`);
  const outPos = res.positionals[0] ?? "";
  const batch = strList(res.values.batch);
  if (!batch.length) {
    if (!outPos) fail(2, "[shot-ipad] Missing required output path <out.png> (or --batch scene:out.png)", USAGE.shot);
    batch.push(`${typeof res.values.scene === "string" ? res.values.scene : "default"}:${outPos}`);
  } else if (outPos) fail(2, "[shot-ipad] Cannot combine positional <out.png> with --batch");
  return validateShotOpts(batch, res.values);
}

function parseTestArgs(argv: readonly string[]) {
  const res = parseCli(argv, "test-ipad", USAGE.test, {
    allowPositionals: false,
    options: optSpec("unit-only ui-only skip-build force-build keep-sim fresh-sim", "device", "only"),
  });
  if (!res) return null;
  const v = res.values;
  const [unitOnly, uiOnly] = [v["unit-only"] === true, v["ui-only"] === true];
  const onlySpecs = strList(v.only);
  if (unitOnly && uiOnly) fail(2, "[test-ipad] Cannot combine --unit-only and --ui-only");
  if (onlySpecs.length && (unitOnly || uiOnly))
    fail(2, "[test-ipad] Cannot combine --only with --unit-only or --ui-only");
  return {
    unitOnly,
    uiOnly,
    onlySpecs,
    skipBuild: v["skip-build"] === true,
    forceBuild: v["force-build"] === true,
    keepSim: v["keep-sim"] === true,
    freshSim: v["fresh-sim"] === true,
    deviceUdid: typeof v.device === "string" ? v.device : "",
  };
}

async function runNodeScript(relPath: string): Promise<void> {
  const { code } = await r.execCmd(process.execPath, [join(REPO_ROOT, relPath)]);
  if (code !== 0) throw new CliExit(code);
}

async function executeBuild(ctx: r.IpadContext, mode: "sim" | "device"): Promise<void> {
  if (mode === "device" && !ctx.deviceUdid) fail(1, "[build-ipad] Set IPAD_DEVICE_UDID in .env for device installs");
  console.log("[build-ipad] Generating canonical 2.5D icons & design tokens -> apps/canvas-ipad/.generated...");
  await runNodeScript("scripts/export-ipad-icons.ts");
  await runNodeScript("scripts/export-ipad-tokens.ts");
  await r.syncWorkspace(ctx, "build-ipad");
  const prep = r.remoteBuildPrepSnippet({
    tag: "build-ipad",
    mode,
    rustProfile: ctx.rustProfile,
    forceBuild: true,
    rustFp: mode === "sim" ? r.fingerprintRust(ctx.repoRoot) : "",
    shaderFp: r.fingerprintShaders(ctx.repoRoot),
    xcgFp: r.fingerprintXcodegen(ctx.repoRoot),
  });
  const xcode =
    mode === "sim"
      ? `echo "[build-ipad] Building Canvas-Dev for iPad Simulator (compile-only, zero simulators booted)..."\nxcodebuild ${r.xcodeSimFlags(ctx.git)} -destination "generic/platform=iOS Simulator" build 2>&1 | grep -E "error:|warning:|BUILD SUCCEEDED|BUILD FAILED" | tail -n 30`
      : `echo "[build-ipad] Unlocking context-signing keychain and building for device (${ctx.deviceUdid})..."
KC="$HOME/Library/Keychains/context-signing.keychain-db"
security unlock-keychain -p "$(cat "$HOME/.config/context-signing/keychain-password")" "$KC"
security list-keychains -d user -s "$KC" "$HOME/Library/Keychains/login.keychain-db"
xcodebuild -project CanvasIPad.xcodeproj -scheme Canvas-Dev -configuration Debug-Dev -destination ${r.shQuote(`platform=iOS,id=${ctx.deviceUdid}`)} -derivedDataPath Build/DerivedData-Device -allowProvisioningUpdates BUILD_COMMIT=${r.shQuote(ctx.git.commit)} BUILD_BRANCH=${r.shQuote(ctx.git.branch)} BUILD_DIRTY=${r.shQuote(ctx.git.dirty)} build | tail -n 25
APP_PATH="Build/DerivedData-Device/Build/Products/Debug-Dev-iphoneos/Context.app"
echo "[build-ipad] Installing $APP_PATH onto device..."
xcrun devicectl device install app --device ${r.shQuote(ctx.deviceUdid)} "$APP_PATH"`;
  const script = `set -euo pipefail\nexport PATH="/opt/homebrew/bin:$HOME/.cargo/bin:$PATH" RUSTUP_TOOLCHAIN=stable\ncd "$HOME/${ctx.remoteDir}"\n${prep}\n${xcode}\n`;
  const { code } = await r.sshBash(ctx.macHost, script);
  if (code !== 0) throw new CliExit(code);
}

function buildShotScript(ctx: r.IpadContext, opts: ShotOpts, sim: r.SimInfo, remoteTmp: string): string {
  const extra = `${opts.query ? ` -shot-query ${r.shQuote(opts.query)}` : ""}${opts.dock ? ` -shot-dock ${r.shQuote(opts.dock)}` : ""}${opts.tool ? ` -shot-tool ${r.shQuote(opts.tool)}` : ""}`;
  return `${r.SIM_BOOT_SNIPPET}
set -euo pipefail
APP_PATH="$HOME/${ctx.remoteDir}/apps/canvas-ipad/Build/DerivedData/Build/Products/Debug-Dev-iphonesimulator/Context.app"
UDID=${r.shQuote(sim.udid)} BUNDLE_ID=${r.shQuote(ctx.bundleId)} REMOTE_DIR_TMP=${r.shQuote(remoteTmp)}
cleanup_remote() { local c=$?; xcrun simctl terminate "$UDID" "$BUNDLE_ID" 2>/dev/null || true; xcrun simctl shutdown "$UDID" 2>/dev/null || true; [[ "$c" -ne 0 ]] && rm -rf "$REMOTE_DIR_TMP" 2>/dev/null || true; }
trap cleanup_remote EXIT INT TERM HUP; mkdir -p "$REMOTE_DIR_TMP"
[[ -d "$APP_PATH" ]] || { echo "[shot-ipad] ERROR: Simulator app not found at $APP_PATH" >&2; echo "[shot-ipad] Run without --skip-build (or run scripts/build-ipad.sh sim) first." >&2; exit 1; }
echo "[shot-ipad] Booting headless simulator (audio/media daemons disabled): ${sim.name} (${sim.udid})..."
if [[ ${r.shQuote(sim.state)} != "Booted" ]]; then xcrun simctl shutdown all 2>/dev/null || true; ipad_boot_sim_headless "$UDID"; else xcrun simctl bootstatus "$UDID" -b >/dev/null; fi
xcrun simctl ui "$UDID" appearance ${r.shQuote(opts.appearance)}; xcrun simctl terminate "$UDID" "$BUNDLE_ID" 2>/dev/null || true; xcrun simctl install "$UDID" "$APP_PATH"
SCENES=("$@")
for i in "\${!SCENES[@]}"; do
  S="\${SCENES[$i]}"; xcrun simctl terminate "$UDID" "$BUNDLE_ID" 2>/dev/null || true
  xcrun simctl launch "$UDID" "$BUNDLE_ID" -shot-scene "$S" -shot-offline${extra} >/dev/null
  sleep ${r.shQuote(opts.settleSecs)}; xcrun simctl io "$UDID" screenshot --type=png "\${REMOTE_DIR_TMP}/shot-\${i}.png" >/dev/null
  echo "[shot-ipad] Captured scene=\${S}"
done
echo "[shot-ipad] Shutting down simulator..."\n`;
}

function formatShotExtras(opts: ShotOpts): string {
  const parts: string[] = [];
  if (opts.dock) parts.push(`dock=${opts.dock}`);
  if (opts.tool) parts.push(`tool=${opts.tool}`);
  if (opts.query) parts.push(`query=${opts.query}`);
  return parts.length ? `, ${parts.join(", ")}` : "";
}

async function cmdShot(
  ctx: r.IpadContext,
  opts: ShotOpts,
  onCleanup: (fn: () => Promise<void> | void) => void,
): Promise<void> {
  const scenes = opts.shots.map((s) => s.scene);
  const remoteTmp = `/tmp/canvas-ipad-shots-${process.pid}-${Math.floor(Date.now() / 1000)}`;
  onCleanup(async () => {
    await r.sshExec(ctx.macHost, `rm -rf ${r.shQuote(remoteTmp)}`, { quiet: true });
  });
  if (!opts.skipBuild) {
    console.log("[shot-ipad] Building Canvas-Dev for iPad Simulator...");
    await executeBuild(ctx, "sim");
  }
  for (const s of opts.shots) mkdirSync(dirname(s.outPath), { recursive: true });
  const extras = formatShotExtras(opts);
  console.log(
    `[shot-ipad] Capturing ${scenes.length} headless iPad screenshot(s) (scenes=${scenes.join(",")}, appearance=${opts.appearance}${extras}, wait=${opts.settleSecs}s)...`,
  );
  const sim = await r.resolveSim(ctx.macHost, "shot-ipad", ctx.preferredSimUdid, opts.deviceUdid);
  const { code } = await r.sshBash(ctx.macHost, buildShotScript(ctx, opts, sim, remoteTmp), scenes);
  if (code !== 0) throw new CliExit(code);
  for (let i = 0; i < opts.shots.length; i++) {
    const outPath = opts.shots[i]?.outPath ?? "";
    const scpArgs = ["-o", "BatchMode=yes", "-q", `${ctx.macHost}:${remoteTmp}/shot-${i}.png`, outPath];
    const scp = await r.execCmd("scp", scpArgs);
    if (scp.code !== 0) throw new CliExit(scp.code);
    console.log(`[shot-ipad] Saved ${outPath} (${statSync(outPath).size} bytes)`);
  }
}

function buildTestScript(
  ctx: r.IpadContext,
  opts: TestOpts,
  sim: r.SimInfo,
  fps: { rustFp: string; shaderFp: string; xcgFp: string },
): string {
  const buildSection = opts.skipBuild
    ? "cd apps/canvas-ipad"
    : `${r.remoteBuildPrepSnippet({ tag: "test-ipad", mode: "sim", rustProfile: "debug", forceBuild: opts.forceBuild, ...fps })}\necho "[test-ipad] Building test targets (build-for-testing)..."\nxcodebuild ${r.xcodeSimFlags(ctx.git)} -destination "generic/platform=iOS Simulator" build-for-testing`;
  return `${r.SIM_BOOT_SNIPPET}
set -euo pipefail
export PATH="/opt/homebrew/bin:$HOME/.cargo/bin:$PATH" RUSTUP_TOOLCHAIN=stable
UDID=${r.shQuote(sim.udid)} BUNDLE_ID=${r.shQuote(ctx.bundleId)} WARM_MARKER="/tmp/canvas-ipad-sim-safe-${sim.udid}" TEST_PASSED=0
cleanup_remote() { xcrun simctl terminate "$UDID" "$BUNDLE_ID" 2>/dev/null || true; if [[ ${bit(opts.keepSim)} -eq 1 && "$TEST_PASSED" -eq 1 ]]; then echo "[test-ipad] Keeping warm audio-disabled simulator booted (\${UDID}) due to --keep-sim."; else rm -f "$WARM_MARKER" 2>/dev/null || true; xcrun simctl shutdown "$UDID" 2>/dev/null || true; fi; }
trap cleanup_remote EXIT INT TERM HUP; cd "$HOME/${ctx.remoteDir}"
${buildSection}
if [[ ${bit(opts.freshSim)} -eq 0 && ${r.shQuote(sim.state)} == "Booted" && -f "$WARM_MARKER" ]]; then
  echo "[test-ipad] Reusing warm audio-disabled simulator: ${sim.name} (${sim.udid})..."
  pkill -f "xcodebuild.*CanvasIPad" 2>/dev/null || true; xcrun simctl terminate "$UDID" "$BUNDLE_ID" 2>/dev/null || true
else
  echo "[test-ipad] Resetting CoreSimulatorService and booting headless simulator (audio/media daemons disabled): ${sim.name} (${sim.udid})..."
  rm -f "$WARM_MARKER"; pkill -f "xcodebuild.*CanvasIPad" 2>/dev/null || true; xcrun simctl shutdown all 2>/dev/null || true; killall -9 com.apple.CoreSimulator.CoreSimulatorService 2>/dev/null || true; sleep 1
  ipad_boot_sim_headless "$UDID"; touch "$WARM_MARKER"
fi
mkdir -p Build/Logs/Test; RESULT_BUNDLE="Build/Logs/Test/last-run.xcresult"; RUN_LOG="Build/Logs/Test/last-run.log"
rm -rf "$RESULT_BUNDLE" "$RUN_LOG" Build/Logs/Test/.diagnose; echo "[test-ipad] Executing xcodebuild test-without-building..."
set +e; xcodebuild ${r.xcodeSimFlags(ctx.git)} -destination "platform=iOS Simulator,id=\${UDID}" -resultBundlePath "$RESULT_BUNDLE" "$@" test-without-building 2>&1 | tee "$RUN_LOG"; TEST_EXIT="\${PIPESTATUS[0]}"; set -e
if [[ "$TEST_EXIT" -ne 0 ]]; then touch Build/Logs/Test/.diagnose; exit "$TEST_EXIT"; fi
TEST_PASSED=1\n`;
}

async function cmdTest(ctx: r.IpadContext, opts: TestOpts): Promise<void> {
  const fps = { rustFp: "", shaderFp: "", xcgFp: "" };
  if (!opts.skipBuild) {
    await runNodeScript("scripts/export-ipad-icons.ts");
    await runNodeScript("scripts/export-ipad-tokens.ts");
    await r.syncWorkspace(ctx, "test-ipad");
    fps.rustFp = r.fingerprintRust(ctx.repoRoot);
    fps.shaderFp = r.fingerprintShaders(ctx.repoRoot);
    fps.xcgFp = r.fingerprintXcodegen(ctx.repoRoot);
  }
  console.log(
    `[test-ipad] Running headless iPad test suite on ${ctx.macHost} (unit_only=${bit(opts.unitOnly)}, ui_only=${bit(opts.uiOnly)}, only=${opts.onlySpecs.length}, skip_build=${bit(opts.skipBuild)}, force_build=${bit(opts.forceBuild)}, keep_sim=${bit(opts.keepSim)}, fresh_sim=${bit(opts.freshSim)})...`,
  );
  const sim = await r.resolveSim(ctx.macHost, "test-ipad", ctx.preferredSimUdid, opts.deviceUdid);
  const onlyArgs = opts.onlySpecs.length
    ? opts.onlySpecs.map((s) => `-only-testing:${s}`)
    : opts.unitOnly
      ? ["-only-testing:CanvasIPadTests"]
      : opts.uiOnly
        ? ["-only-testing:CanvasIPadUITests"]
        : [];
  const { code } = await r.sshBash(ctx.macHost, buildTestScript(ctx, opts, sim, fps), onlyArgs);
  if (code !== 0) {
    await r.diagnoseXcresult(ctx.macHost, ctx.remoteDir);
    throw new CliExit(code);
  }
}

async function runLocked(
  host: string,
  label: string,
  body: (onCleanup: (fn: () => Promise<void> | void) => void) => Promise<void>,
): Promise<void> {
  const cleanups: (() => Promise<void> | void)[] = [];
  let cleaning = false;
  const runCleanups = async (): Promise<void> => {
    if (cleaning) return;
    cleaning = true;
    for (const fn of [...cleanups].reverse()) {
      try {
        await fn();
      } catch {
        /* best-effort */
      }
    }
  };
  const onSig = (code: number) => () => {
    r.killActiveChild();
    void runCleanups().finally(() => process.exit(code));
  };
  const sigs: readonly [NodeJS.Signals, () => void][] = [
    ["SIGINT", onSig(130)],
    ["SIGTERM", onSig(143)],
    ["SIGHUP", onSig(129)],
  ];
  for (const [s, fn] of sigs) process.once(s, fn);
  try {
    cleanups.push(await r.acquirePhotonLock(host, label));
    await body((fn) => cleanups.push(fn));
  } finally {
    for (const [s, fn] of sigs) process.off(s, fn);
    await runCleanups();
  }
}

function parseBuildArgs(argv: readonly string[]): "sim" | "device" | null {
  if (argv.includes("-h") || argv.includes("--help")) return (console.log(USAGE.build), null);
  const mode = argv[0] ?? "sim";
  if (argv.length > 1 || (mode !== "sim" && mode !== "device")) fail(1, "Usage: scripts/build-ipad.sh [sim|device]");
  return mode;
}

async function main(): Promise<void> {
  r.loadEnv(REPO_ROOT);
  const [subcmd, ...rest] = process.argv.slice(2);
  if (subcmd === "build") {
    const mode = parseBuildArgs(rest);
    if (!mode) return;
    const ctx = r.buildContext(REPO_ROOT);
    await runLocked(ctx.macHost, `build-ipad:${mode}`, () => executeBuild(ctx, mode));
  } else if (subcmd === "shot") {
    const opts = parseShotArgs(rest);
    if (!opts) return;
    const ctx = r.buildContext(REPO_ROOT);
    await runLocked(ctx.macHost, `shot-ipad:${opts.shots.map((s) => s.scene).join(" ")}`, (c) => cmdShot(ctx, opts, c));
  } else if (subcmd === "test") {
    const opts = parseTestArgs(rest);
    if (!opts) return;
    const ctx = r.buildContext(REPO_ROOT);
    const label = `test-ipad:unit=${bit(opts.unitOnly)}:ui=${bit(opts.uiOnly)}:only=${opts.onlySpecs.length}:skip=${bit(opts.skipBuild)}:keep=${bit(opts.keepSim)}`;
    await runLocked(ctx.macHost, label, () => cmdTest(ctx, opts));
  } else {
    fail(2, "Usage: node scripts/ipad.ts <build|shot|test> [options]");
  }
}

main().catch((err: unknown) => {
  if (err instanceof CliExit) {
    if (err.message) process.stderr.write(`${err.message}\n`);
    process.exit(err.code);
  }
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
