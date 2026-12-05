// Shared SSH, photon flock, workspace sync, fingerprinting, simulator lookup, and xcresult diagnostics.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join, relative } from "node:path";

export type GitMeta = { readonly commit: string; readonly branch: string; readonly dirty: string };
export type SimInfo = { readonly udid: string; readonly state: string; readonly name: string };
export type IpadContext = ReturnType<typeof buildContext>;
type ExecOpts = { stdin?: string; capture?: boolean; quiet?: boolean; timeoutMs?: number };

const LOCK_NAME = "canvas-ipad";
const SKIP_DIRS = new Set([".git", "target", "Build", "pkg", "DerivedData", ".build", "node_modules"]);
const DIAG_LOG_RE =
  /(Assertion Failure|UI Testing Failure|failed \(|error:|Fatal error|AttributeGraph:|Publishing changes from within view updates|UIKit.*warning|SwiftUI.*warning|EXC_BAD_ACCESS|SIGABRT|TEST FAILED)/i;
const LOCK_PY = `import base64,fcntl,os,signal,sys
p,h=base64.b64decode(sys.argv[2]).decode('utf-8','replace'),base64.b64decode(sys.argv[3]).decode('utf-8','replace')
fd=os.open(p,os.O_CREAT|os.O_RDWR,0o666)
try: os.chmod(p,0o666)
except OSError: pass
try: fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
except BlockingIOError:
 os.lseek(fd,0,os.SEEK_SET); print('WAITING '+(os.read(fd,512).decode('utf-8','replace').strip() or 'unknown'),flush=True); fcntl.flock(fd,fcntl.LOCK_EX)
os.lseek(fd,0,os.SEEK_SET); os.ftruncate(fd,0); os.write(fd,(h+'\\n').encode('utf-8')); print('ACQUIRED',flush=True)
signal.signal(signal.SIGTERM,lambda *_:sys.exit(0)); signal.signal(signal.SIGHUP,lambda *_:sys.exit(0))
try: sys.stdin.read(1)
except Exception: pass`;

export const SIM_BOOT_SNIPPET = `ipad_boot_sim_headless() {
  xcrun simctl boot "$1" --disabledJob=com.apple.audio.systemsoundserver-simd --disabledJob=com.apple.telephonyutilities.callservicesd --disabledJob=com.apple.avconferenced --disabledJob=com.apple.mediaremoted
  xcrun simctl bootstatus "$1" -b >/dev/null
}`;

// Each tuple: [localSrcSpaceSep, remoteDst (empty => same as src), extraRsyncFlags].
const SYNC_SPECS: readonly [string, string, string][] = [
  ["apps/canvas-web/src/lib/gpu/toolbar-icons-bezier.json", "", ""],
  ["apps/sidebar/resources/AppIcon.icon/", "", "--delete"],
  ["assets/fonts/", "", "--delete"],
  ["assets/fallback-fonts/", "", "--delete --include=NotoEmoji-VariableFont_wght.ttf --exclude=*"],
  ["Cargo.toml Cargo.lock", ".", "--delete --exclude=target/ --exclude=Build/ --exclude=*.xcodeproj/ --exclude=pkg/"],
  ["crates/", "", "--delete --exclude=pkg/"],
  ["apps/canvas-server/", "", "--delete"],
  ["apps/canvas-ipad/", "", "--delete --exclude=Build/ --exclude=*.xcodeproj/"],
];

let activeChild: ChildProcess | null = null;
export const killActiveChild = (): void => {
  if (activeChild?.exitCode === null) activeChild.kill("SIGTERM");
};
export const shQuote = (s: string): string => `'${s.replaceAll("'", "'\\''")}'`;
const strVal = (v: unknown, fb = ""): string => (typeof v === "string" || typeof v === "number" ? String(v) : fb);
const tryGit = (root: string, args: readonly string[]): string => {
  const r = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : "";
};
const primaryRootOf = (root: string): string => {
  const c = tryGit(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  return c ? dirname(c) : root;
};

/** Worktree-aware `.env` loader matching `scripts/lib/load-env.sh` without overwriting caller env. */
export function loadEnv(repoRoot: string): void {
  const envFile = [join(repoRoot, ".env"), join(primaryRootOf(repoRoot), ".env")].find((p) => existsSync(p));
  if (!envFile) return;
  for (const raw of readFileSync(envFile, "utf8").split("\n")) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(raw.replace(/\r$/, "").trimStart());
    if (m?.[1] && process.env[m[1]] === undefined) {
      process.env[m[1]] = (m[2] ?? "").replace(/^"|"$/g, "").replace(/^'|'$/g, "");
    }
  }
}

export function buildContext(repoRoot: string) {
  const macHost = process.env.DEPLOY_MAC_HOST ?? "";
  if (!macHost) throw new Error("Set DEPLOY_MAC_HOST in .env");
  return {
    repoRoot,
    primaryRoot: primaryRootOf(repoRoot),
    macHost,
    remoteDir: "dev/canvas-ipad-build",
    bundleId: process.env.IOS_BUNDLE_ID_DEV ?? "com.example.context.canvas.dev",
    preferredSimUdid: process.env.IPAD_SIM_UDID ?? "",
    deviceUdid: process.env.IPAD_DEVICE_UDID ?? "",
    rustProfile: process.env.IPAD_RUST_PROFILE ?? "release",
    git: {
      commit: tryGit(repoRoot, ["rev-parse", "HEAD"]),
      branch:
        tryGit(repoRoot, ["symbolic-ref", "--short", "HEAD"]) ||
        tryGit(repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"]),
      dirty: tryGit(repoRoot, ["status", "--porcelain"]) ? "1" : "0",
    },
  };
}

function buildStdio(opts?: ExecOpts): ("pipe" | "ignore" | "inherit")[] {
  const i = opts?.stdin !== undefined ? "pipe" : "ignore";
  return opts?.capture ? [i, "pipe", "ignore"] : opts?.quiet ? [i, "ignore", "ignore"] : [i, "inherit", "inherit"];
}

export function execCmd(
  cmd: string,
  args: readonly string[],
  opts?: ExecOpts,
): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: buildStdio(opts) });
    if (!opts?.capture) activeChild = child;
    let stdout = "";
    const timer = opts?.timeoutMs ? setTimeout(() => child.kill("SIGTERM"), opts.timeoutMs) : null;
    if (opts?.stdin !== undefined && child.stdin) {
      child.stdin.on("error", () => {});
      child.stdin.end(opts.stdin);
    }
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (c: string) => (stdout += c));
    const done = (code: number): void => {
      if (timer) clearTimeout(timer);
      if (activeChild === child) activeChild = null;
      resolve({ code, stdout });
    };
    child.on("error", () => done(1));
    child.on("close", (code, sig) => done(code ?? (sig ? 128 : 1)));
  });
}

export const sshExec = (host: string, cmd: string, opts?: ExecOpts) =>
  execCmd("ssh", ["-o", "BatchMode=yes", host, cmd], opts);
const sshCapture = (host: string, cmd: string, timeoutMs = 25_000) => sshExec(host, cmd, { capture: true, timeoutMs });
export const sshBash = (host: string, script: string, args: readonly string[] = []) =>
  sshExec(host, args.length ? `bash -s -- ${args.map(shQuote).join(" ")}` : "bash -s", { stdin: script });

/** Crash-safe kernel `fcntl.flock` on `photon:/tmp/canvas-ipad-photon.lock` matching `photon-lock.sh`. */
export function acquirePhotonLock(host: string, label: string): Promise<() => void> {
  if (process.env.PHOTON_LOCK_HELD_canvas_ipad === "1" || process.env.PHOTON_LOCK_HELD_ipad === "1") {
    return Promise.resolve(() => {});
  }
  const hostName = (hostname().split(".")[0] ?? "") || "unknown";
  const holder = `${label} host=${hostName} pid=${process.pid} started=${new Date().toISOString().replace(/\.\d{3}Z$/, "Z")}`;
  const b64 = (s: string): string => Buffer.from(s, "utf8").toString("base64");
  const py = `python3 -u -c 'import base64,sys; exec(base64.b64decode(sys.argv[1]).decode())' ${b64(LOCK_PY)} ${b64(`/tmp/${LOCK_NAME}-photon.lock`)} ${b64(holder)}`;
  const args = ["-o", "BatchMode=yes", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3", host, py];
  const child = spawn("ssh", args, { stdio: ["pipe", "pipe", "inherit"] });
  child.stdin.on("error", () => {});
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    child.stdin.destroy();
    if (child.exitCode === null) child.kill("SIGTERM");
    delete process.env.PHOTON_LOCK_HELD_canvas_ipad;
  };
  return new Promise((resolve, reject) => {
    let buf = "";
    let acquired = false;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      const lines = (buf + chunk).split("\n");
      buf = lines.pop() ?? "";
      for (const line of lines.map((l) => l.replace(/\r$/, ""))) {
        if (line.startsWith("WAITING "))
          process.stderr.write(`[photon-lock:${LOCK_NAME}] Queued behind active photon job (${line.slice(8)})...\n`);
        else if (line === "ACQUIRED" && !acquired) {
          acquired = true;
          process.env.PHOTON_LOCK_HELD_canvas_ipad = "1";
          resolve(release);
        }
      }
    });
    child.on("close", () => {
      if (acquired) return;
      process.stderr.write(`[photon-lock:${LOCK_NAME}] ERROR: Failed to acquire lock on photon.\n`);
      release();
      reject(new Error("Failed to acquire lock on photon"));
    });
  });
}

export async function syncWorkspace(ctx: IpadContext, tag: string): Promise<void> {
  const { repoRoot, primaryRoot, macHost, remoteDir } = ctx;
  console.log(
    `[${tag}] Syncing crates + assets/fonts + vector NotoEmoji + 3D toolbar asset + AppIcon.icon + apps/canvas-ipad to ${macHost}:~/${remoteDir}...`,
  );
  const dirs =
    "apps/canvas-server apps/canvas-ipad apps/canvas-web/src/lib/gpu apps/sidebar/resources/AppIcon.icon crates assets/fonts assets/fallback-fonts";
  const must = async (cmd: string, args: readonly string[]): Promise<void> => {
    const { code } = await execCmd(cmd, args);
    if (code !== 0) throw new Error(`${cmd} exited with code ${code}`);
  };
  const mkdirs = dirs
    .split(" ")
    .map((d) => `~/${remoteDir}/${d}`)
    .join(" ");
  await must("ssh", ["-o", "BatchMode=yes", macHost, `mkdir -p ${mkdirs}`]);
  for (const [src, dst, flags] of SYNC_SPECS) {
    const target = dst === "." ? "" : dst || src;
    await must("rsync", [
      "-az",
      ...(flags ? flags.split(" ") : []),
      ...src.split(" ").map((s) => `${repoRoot}/${s}`),
      `${macHost}:${remoteDir}/${target}`,
    ]);
  }
  const cfg = "apps/canvas-ipad/Configs/Local.xcconfig";
  if (!existsSync(join(repoRoot, cfg)) && existsSync(join(primaryRoot, cfg))) {
    await must("rsync", ["-az", join(primaryRoot, cfg), `${macHost}:${remoteDir}/${cfg}`]);
  }
}

function walkRel(root: string, subdir: string): string[] {
  const base = join(root, subdir);
  if (!existsSync(base)) return [];
  const out: string[] = [];
  const visit = (dir: string): void => {
    for (const ent of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const full = join(dir, ent.name);
      if (ent.isDirectory() && !SKIP_DIRS.has(ent.name) && !ent.name.endsWith(".xcodeproj")) visit(full);
      else if (ent.isFile()) out.push(relative(root, full).replaceAll("\\", "/"));
    }
  };
  visit(base);
  return out;
}

function hashFiles(root: string, rels: readonly string[], content: boolean): string {
  const h = createHash("sha256");
  for (const rel of [...rels].sort()) {
    const full = join(root, rel);
    if (!existsSync(full) || !statSync(full).isFile()) continue;
    h.update(`${rel}\0`, "utf8");
    if (content) h.update(readFileSync(full)).update("\0");
  }
  return h.digest("hex");
}

export const fingerprintRust = (root: string): string =>
  hashFiles(root, ["Cargo.toml", "Cargo.lock", ...walkRel(root, "crates")], true);

export function fingerprintXcodegen(root: string): string {
  const h = createHash("sha256");
  const cfg = "apps/canvas-ipad/project.yml";
  if (existsSync(join(root, cfg)))
    h.update(`${cfg}\0`, "utf8")
      .update(readFileSync(join(root, cfg)))
      .update("\0");
  const subs =
    "apps/canvas-ipad/Sources apps/canvas-ipad/Tests apps/canvas-ipad/Resources apps/sidebar/resources/AppIcon.icon assets/fonts".split(
      " ",
    );
  const layout = [...subs.flatMap((d) => walkRel(root, d)), "assets/fallback-fonts/NotoEmoji-VariableFont_wght.ttf"];
  return h.update(hashFiles(root, layout, false), "ascii").digest("hex");
}

type RawDev = Record<string, unknown>;
function pickSimDevice(byRt: Record<string, unknown>, preferred: string, requested: string): RawDev | undefined {
  const all = Object.entries(byRt).flatMap(([rt, list]) =>
    Array.isArray(list)
      ? list.filter((d): d is RawDev => Boolean(d && typeof d === "object")).map((dev) => ({ rt, dev }))
      : [],
  );
  if (requested) return all.find(({ dev }) => dev.udid === requested)?.dev;
  const avail = all.filter(({ rt, dev }) => rt.includes("iOS") && dev.isAvailable !== false).map(({ dev }) => dev);
  const byPref = preferred ? avail.find((d) => d.udid === preferred) : undefined;
  return (
    byPref ??
    ["iPad Pro 11-inch (M4)", "iPad Pro", "iPad"]
      .map((p) => avail.find((d) => strVal(d.name).includes(p)))
      .find(Boolean)
  );
}

export async function resolveSim(host: string, tag: string, preferred: string, requested: string): Promise<SimInfo> {
  const { code, stdout } = await sshCapture(host, "xcrun simctl list devices -j");
  if (code !== 0 || !stdout.trim()) throw new Error(`[${tag}] ERROR: Failed to query simulators on photon.`);
  const parsed: unknown = JSON.parse(stdout);
  const devices =
    parsed && typeof parsed === "object" && "devices" in parsed && parsed.devices && typeof parsed.devices === "object"
      ? (parsed.devices as Record<string, unknown>)
      : {};
  const hit = pickSimDevice(devices, preferred, requested);
  if (!hit)
    throw new Error(
      requested
        ? `[${tag}] ERROR: Simulator UDID not found on photon: ${requested}`
        : `[${tag}] ERROR: No available iPad Simulator found on photon.`,
    );
  return { udid: strVal(hit.udid), state: strVal(hit.state), name: strVal(hit.name) };
}

export const xcodeSimFlags = (g: GitMeta): string =>
  `-project CanvasIPad.xcodeproj -scheme Canvas-Dev -configuration Debug-Dev -sdk iphonesimulator ARCHS=arm64 ONLY_ACTIVE_ARCH=YES -derivedDataPath Build/DerivedData CODE_SIGNING_ALLOWED=NO BUILD_COMMIT=${shQuote(g.commit)} BUILD_BRANCH=${shQuote(g.branch)} BUILD_DIRTY=${shQuote(g.dirty)}`;

export function remoteBuildPrepSnippet(o: {
  tag: string;
  mode: "sim" | "device";
  rustProfile: string;
  forceBuild: boolean;
  rustFp: string;
  xcgFp: string;
}): string {
  const target = o.mode === "sim" ? "aarch64-apple-ios-sim" : "aarch64-apple-ios";
  const rel = o.mode === "device" && o.rustProfile === "release";
  const lib = `target/${target}/${rel ? "release" : "debug"}/libcanvas_ffi.a`;
  const f = o.forceBuild ? "1" : "0";
  const fpWrite = o.mode === "sim" ? `printf '%s\\n' ${shQuote(o.rustFp)} > "$RUST_FP_FILE"` : `rm -f "$RUST_FP_FILE"`;
  return `RUST_TARGET=${shQuote(target)}
rustup target list --installed | grep -qx "$RUST_TARGET" || rustup target add "$RUST_TARGET"
mkdir -p apps/canvas-ipad/Build/lib; RUST_FP_FILE="apps/canvas-ipad/Build/.rust-sim.sha256"
if [[ "${f}" -eq 0 && ${shQuote(o.rustFp)} == "$(cat "$RUST_FP_FILE" 2>/dev/null || true)" && -f "apps/canvas-ipad/Build/lib/libcanvas_ffi.a" && -f "${lib}" ]]; then
  echo "[${o.tag}] Skipping cargo build (Rust inputs unchanged)."
else
  echo "[${o.tag}] Building libcanvas_ffi.a for $RUST_TARGET..."
  IPHONEOS_DEPLOYMENT_TARGET=26.0 CARGO_BUILD_JOBS=4 cargo build ${rel ? "--release " : ""}-p canvas-ffi --target "$RUST_TARGET"
  cp "${lib}" apps/canvas-ipad/Build/lib/libcanvas_ffi.a; ${fpWrite}
fi
cd apps/canvas-ipad; XCG_FP_FILE="Build/.xcodegen.sha256"
if [[ "${f}" -eq 0 && ${shQuote(o.xcgFp)} == "$(cat "$XCG_FP_FILE" 2>/dev/null || true)" && -f "CanvasIPad.xcodeproj/project.pbxproj" ]]; then
  echo "[${o.tag}] Skipping xcodegen (project.yml + file list unchanged)."
else
  echo "[${o.tag}] Running xcodegen..."; xcodegen generate; printf '%s\\n' ${shQuote(o.xcgFp)} > "$XCG_FP_FILE"
fi`;
}

function collectFailedNodes(node: unknown, out: string[]): void {
  if (Array.isArray(node)) {
    for (const n of node) collectFailedNodes(n, out);
    return;
  }
  if (!node || typeof node !== "object") return;
  const r = node as Record<string, unknown>;
  const type = strVal(r.nodeType);
  if (
    strVal(r.result).toLowerCase() === "failed" &&
    ["Test Case", "Failure Message", "Source Code Context"].includes(type)
  ) {
    const name = strVal(r.name);
    const det = strVal(r.details).trim();
    out.push(`  - [${type}] ${name}${det && det !== name ? `: ${det}` : ""}`);
  }
  for (const k of ["children", "testNodes", "testFailures"]) collectFailedNodes(r[k], out);
}

async function fetchXcresult(
  host: string,
  kind: "summary" | "tests",
  path: string,
): Promise<Record<string, unknown> | null> {
  const { code, stdout } = await sshCapture(
    host,
    `xcrun xcresulttool get test-results ${kind} --path ${shQuote(path)}`,
  );
  if (code !== 0 || !stdout.trim()) return null;
  try {
    const p: unknown = JSON.parse(stdout);
    return p && typeof p === "object" && !Array.isArray(p) ? (p as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function printSummary(s: Record<string, unknown>): void {
  const hdr = `[test-ipad] Summary (${strVal(s.title, "Test Run")}): ${strVal(s.passedTests, "?")}/${strVal(s.totalTestCount, "?")} passed, ${strVal(s.failedTests, "?")} failed\n`;
  process.stderr.write(hdr);
  if (!Array.isArray(s.testFailures) || !s.testFailures.length) return;
  const rows = s.testFailures.slice(0, 20).flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const f = item as Record<string, unknown>;
    return [
      `  * ${strVal(f.testName) || strVal(f.targetName, "unknown")}: ${strVal(f.failureText).trim().replaceAll("\n", " | ").slice(0, 400)}`,
    ];
  });
  process.stderr.write(`[test-ipad] Failing tests:\n${rows.join("\n")}\n`);
}

export async function diagnoseXcresult(host: string, remoteDir: string): Promise<void> {
  const base = `$HOME/${remoteDir}/apps/canvas-ipad/Build/Logs/Test`;
  const probe = (
    await sshCapture(
      host,
      `test -f "${base}/.diagnose" && { [ -e "${base}/last-run.xcresult" ] && printf 'B:%s' "${base}/last-run.xcresult" || echo N; }`,
      10_000,
    )
  ).stdout.trim();
  if (!probe) return;
  process.stderr.write("\n[test-ipad] === Failure Diagnostics ===\n");
  if (probe.startsWith("B:")) {
    const bundle = probe.slice(2);
    const summary = await fetchXcresult(host, "summary", bundle);
    if (summary) printSummary(summary);
    const nodes: string[] = [];
    collectFailedNodes(await fetchXcresult(host, "tests", bundle), nodes);
    if (nodes.length) process.stderr.write(`[test-ipad] Failure tree:\n${nodes.slice(0, 30).join("\n")}\n`);
  } else {
    process.stderr.write("[test-ipad] (No .xcresult bundle found at Build/Logs/Test/last-run.xcresult)\n");
  }
  const lines = (await sshCapture(host, `cat "${base}/last-run.log" 2>/dev/null || true`, 15_000)).stdout.split("\n");
  const matched = [...new Set(lines.map((l) => l.trim()).filter((l) => l && DIAG_LOG_RE.test(l)))];
  const shown = matched.length ? matched.slice(-40) : lines.slice(-30).filter(Boolean);
  if (shown.length) {
    const title = matched.length ? "Key log / runtime warning lines" : "Last 30 lines of xcodebuild output";
    process.stderr.write(`[test-ipad] ${title}:\n${shown.map((l) => `  | ${l.slice(0, 400)}`).join("\n")}\n`);
  }
  process.stderr.write("[test-ipad] === End Diagnostics ===\n\n");
}
