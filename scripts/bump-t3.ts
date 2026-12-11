#!/usr/bin/env node
// One-command T3 Code release bumper: moves `vendor/t3code` to a released tag `vX.Y.Z`, aligns
// `apps/sidebar/package.json` (`t3`) and `pnpm-workspace.yaml` (`effect` + release-age excludes),
// detaches stale worktree symlinks, and installs both workspaces.
//
// Usage:
//   pnpm bump:t3 <version>     # e.g. pnpm bump:t3 0.1.14 (or v0.1.14)
//   pnpm bump:t3 --latest      # resolve latest published `t3` version on npm
//   pnpm bump:t3 <ver> --dry-run
//   pnpm bump:t3 <ver> --no-install
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseYamlSectionMap } from "./invariants-repo-rules.ts";

const ROOT = resolve(import.meta.dirname, "..");
const VENDOR_DIR = join(ROOT, "vendor/t3code");
const SIDEBAR_PKG_PATH = join(ROOT, "apps/sidebar/package.json");
const RELEASE_PIN_PATH = join(ROOT, "packages/agents/t3-release.json");
const ROOT_WORKSPACE_PATH = join(ROOT, "pnpm-workspace.yaml");
const T3_PACKAGES = ["client-runtime", "contracts", "shared", "ssh"] as const;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const EFFECT_OVERRIDE_LINE_RE = /^( {2}(?:"@effect\/[^"]+"|effect):\s*)(["']?)([^"'\s#]+)\2(.*)$/;
const EFFECT_EXCLUDE_LINE_RE = /^( {2}-\s*)(["']?)((?:@effect\/[^@"'\s]+|effect)@)([^"'\s#]+)\2(.*)$/;
const T3_EXCLUDE_LINE_RE = /^( {2}-\s*)(["']?)t3@([^"'\s#]+)\2(.*)$/;

export interface BumpArgs {
  readonly version: string | null;
  readonly latest: boolean;
  readonly dryRun: boolean;
  readonly noInstall: boolean;
  readonly help: boolean;
}

const FLAG_SET = new Set(["--latest", "--dry-run", "--no-install", "-h", "--help"]);

export function parseBumpArgs(argv: readonly string[]): BumpArgs {
  const flags = new Set<string>();
  const positionals: string[] = [];
  for (const arg of argv) {
    if (FLAG_SET.has(arg)) flags.add(arg);
    else if (arg.startsWith("-")) throw new Error(`Unknown flag: ${arg}`);
    else positionals.push(arg);
  }
  if (positionals.length > 1) throw new Error(`Unexpected extra argument: ${positionals[1] ?? ""}`);
  const version = positionals[0] ? positionals[0].replace(/^v/, "") : null;
  if (version !== null && !SEMVER_RE.test(version)) {
    throw new Error(`Invalid semver version "${version}" (expected e.g. 0.1.14).`);
  }
  return {
    version,
    latest: flags.has("--latest"),
    dryRun: flags.has("--dry-run"),
    noInstall: flags.has("--no-install"),
    help: flags.has("-h") || flags.has("--help"),
  };
}

/** Update exact `"t3"` dependency in `apps/sidebar/package.json` while preserving JSON formatting. */
export function updateSidebarPackageJson(source: string, nextVersion: string): string {
  const re = /("t3"\s*:\s*")([^"]+)(")/;
  if (!re.test(source)) {
    throw new Error('Could not find `"t3"` dependency in apps/sidebar/package.json.');
  }
  return source.replace(re, `$1${nextVersion}$3`);
}

function replaceYamlLine(
  line: string,
  section: string,
  nextT3Version: string,
  nextEffectVersion: string | null,
): string {
  if (section === "minimumReleaseAgeExclude") {
    if (T3_EXCLUDE_LINE_RE.test(line)) {
      return line.replace(T3_EXCLUDE_LINE_RE, `$1$2t3@${nextT3Version}$2$4`);
    }
    if (nextEffectVersion && EFFECT_EXCLUDE_LINE_RE.test(line)) {
      return line.replace(EFFECT_EXCLUDE_LINE_RE, `$1$2$3${nextEffectVersion}$2$5`);
    }
    return line;
  }
  if ((section === "catalog" || section === "overrides") && nextEffectVersion && EFFECT_OVERRIDE_LINE_RE.test(line)) {
    return line.replace(EFFECT_OVERRIDE_LINE_RE, `$1$2${nextEffectVersion}$2$4`);
  }
  return line;
}

/**
 * Update `t3@<ver>` in `minimumReleaseAgeExclude` and (when upstream moved Effect) align `effect`
 * and `@effect/*` across `catalog`, `overrides`, and `minimumReleaseAgeExclude`.
 */
export function updateRootWorkspaceYaml(
  source: string,
  nextT3Version: string,
  nextEffectVersion: string | null,
): string {
  let section = "";
  let replacedT3Exclude = false;
  const out: string[] = [];
  for (const line of source.split("\n")) {
    const header = /^([A-Za-z0-9_-]+):\s*(?:#.*)?$/.exec(line);
    if (header?.[1]) {
      section = header[1];
      out.push(line);
      continue;
    }
    if (section === "minimumReleaseAgeExclude" && T3_EXCLUDE_LINE_RE.test(line)) {
      replacedT3Exclude = true;
    }
    out.push(replaceYamlLine(line, section, nextT3Version, nextEffectVersion));
  }
  if (!replacedT3Exclude) {
    const idx = out.findIndex((l) => /^minimumReleaseAgeExclude:\s*(?:#.*)?$/.test(l));
    if (idx >= 0) out.splice(idx + 1, 0, `  - t3@${nextT3Version}`);
  }
  return out.join("\n");
}

function runCapture(cmd: string, args: readonly string[], cwd: string): string {
  return execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function runInherit(cmd: string, args: readonly string[], cwd: string, extraEnv?: NodeJS.ProcessEnv): void {
  execFileSync(cmd, args, {
    cwd,
    stdio: "inherit",
    env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
  });
}

function resolveTargetVersion(opts: BumpArgs): string {
  if (opts.latest) {
    const latest = runCapture("npm", ["view", "t3", "version"], ROOT);
    if (!SEMVER_RE.test(latest)) throw new Error(`Unexpected npm version for t3: "${latest}"`);
    return latest;
  }
  if (!opts.version) {
    throw new Error("Specify a target version (e.g. `pnpm bump:t3 0.1.14`) or pass `--latest`.");
  }
  const published = runCapture("npm", ["view", `t3@${opts.version}`, "version"], ROOT);
  if (published !== opts.version) {
    throw new Error(`t3@${opts.version} is not published on npm (npm returned "${published}").`);
  }
  return opts.version;
}

function unlinkVendorSymlinks(): void {
  const candidates = [
    join(VENDOR_DIR, "node_modules"),
    ...T3_PACKAGES.map((pkg) => join(VENDOR_DIR, "packages", pkg, "node_modules")),
  ];
  for (const dir of candidates) {
    try {
      if (lstatSync(dir).isSymbolicLink()) unlinkSync(dir);
    } catch {
      // Missing path; nothing to unlink.
    }
  }
}

function printDiffSummary(prevSha: string): void {
  try {
    const stat = runCapture(
      "git",
      [
        "diff",
        "--stat",
        `${prevSha}..HEAD`,
        "--",
        "packages/client-runtime",
        "packages/contracts",
        "packages/shared",
        "packages/ssh",
      ],
      VENDOR_DIR,
    );
    if (stat) console.log(`\nUpstream adapter surface diff:\n${stat}`);
  } catch {
    // Shallow clone without shared ancestry; skip diff stat.
  }
}

function printUsage(): void {
  console.log(
    [
      "Usage: pnpm bump:t3 <version | --latest> [--dry-run] [--no-install]",
      "",
      "Moves vendor/t3code to upstream tag v<version>, updates apps/sidebar/package.json",
      "and pnpm-workspace.yaml (including Effect pins if upstream moved), detaches stale",
      "worktree symlinks, and installs vendor/t3code + root dependencies.",
    ].join("\n"),
  );
}

interface TagPlan {
  readonly targetVersion: string;
  readonly tag: string;
  readonly tagCommit: string;
  readonly prevSha: string;
  readonly rootWsYaml: string;
  readonly curEffect: string | null;
  readonly nextEffect: string | null;
  readonly effectChanged: boolean;
}

function assertCleanVendor(): void {
  if (!existsSync(join(VENDOR_DIR, ".git"))) {
    throw new Error("vendor/t3code is not initialized; run `git submodule update --init vendor/t3code` first.");
  }
  const dirty = runCapture("git", ["status", "--porcelain"], VENDOR_DIR);
  if (dirty.length > 0) throw new Error(`vendor/t3code has local changes:\n${dirty}`);
}

function resolveUpstreamRemote(): string {
  try {
    const url = runCapture("git", ["config", "--file", ".gitmodules", "--get", "submodule.vendor/t3code.url"], ROOT);
    if (url.length > 0) return url;
  } catch {
    // Fall back to configured git remote.
  }
  return "origin";
}

function fetchAndInspectTag(targetVersion: string): TagPlan {
  const tag = `v${targetVersion}`;
  const prevSha = runCapture("git", ["rev-parse", "HEAD"], VENDOR_DIR);
  const remote = resolveUpstreamRemote();
  console.log(`Fetching upstream ${tag} in vendor/t3code from ${remote}...`);
  runInherit("git", ["fetch", "--no-tags", "--depth=1", remote, `refs/tags/${tag}:refs/tags/${tag}`], VENDOR_DIR);
  const tagCommit = runCapture("git", ["rev-parse", `${tag}^{commit}`], VENDOR_DIR);

  const vendorWsYaml = runCapture("git", ["show", `${tagCommit}:pnpm-workspace.yaml`], VENDOR_DIR);
  const rootWsYaml = readFileSync(ROOT_WORKSPACE_PATH, "utf8");
  const curEffect = parseYamlSectionMap(rootWsYaml, "catalog").get("effect") ?? null;
  const nextEffect = parseYamlSectionMap(vendorWsYaml, "catalog").get("effect") ?? null;
  const effectChanged = Boolean(nextEffect && nextEffect !== curEffect);
  return { targetVersion, tag, tagCommit, prevSha, rootWsYaml, curEffect, nextEffect, effectChanged };
}

function applyBump(plan: TagPlan, noInstall: boolean): void {
  runInherit("git", ["checkout", "--detach", "--quiet", plan.tagCommit], VENDOR_DIR);
  writeFileSync(SIDEBAR_PKG_PATH, updateSidebarPackageJson(readFileSync(SIDEBAR_PKG_PATH, "utf8"), plan.targetVersion));
  writeFileSync(
    RELEASE_PIN_PATH,
    `${JSON.stringify({ version: plan.targetVersion, commit: plan.tagCommit }, null, 2)}\n`,
  );
  writeFileSync(
    ROOT_WORKSPACE_PATH,
    updateRootWorkspaceYaml(plan.rootWsYaml, plan.targetVersion, plan.effectChanged ? plan.nextEffect : null),
  );
  unlinkVendorSymlinks();
  if (noInstall) return;

  runInherit(
    "pnpm",
    [
      "-C",
      "vendor/t3code",
      "install",
      "--frozen-lockfile",
      "--filter",
      "@t3tools/client-runtime...",
      "--filter",
      "@t3tools/ssh...",
    ],
    ROOT,
    { pnpm_config_manage_package_manager_versions: "false" },
  );
  runInherit("pnpm", ["install"], ROOT);
}

function printNextSteps(effectChanged: boolean): void {
  const lines = [
    "\nNext steps:",
    ...(effectChanged
      ? ["  0. (Optional) Commit pnpm-workspace.yaml + pnpm-lock.yaml Effect alignment first to isolate diffs."]
      : []),
    "  1. Reconcile any TypeScript/Layer breakage in packages/agents/src/lib/ or src/desktop/",
    "  2. pnpm check --no-cache",
    "  3. pnpm smoke:t3",
    "  4. bash scripts/redeploy-sidebar.sh",
  ];
  console.log(lines.join("\n"));
}

function main(): void {
  const opts = parseBumpArgs(process.argv.slice(2));
  if (opts.help) {
    printUsage();
    return;
  }
  assertCleanVendor();
  const plan = fetchAndInspectTag(resolveTargetVersion(opts));
  const effectNote = plan.effectChanged ? " (will align)" : " (unchanged)";
  console.log(`Target: t3@${plan.targetVersion} (tag ${plan.tag} -> ${plan.tagCommit.slice(0, 8)})`);
  console.log(`Effect: ${plan.curEffect ?? "unknown"} -> ${plan.nextEffect ?? "unknown"}${effectNote}`);
  if (opts.dryRun) {
    console.log("Dry run complete; no files were modified.");
    return;
  }
  applyBump(plan, opts.noInstall);
  printDiffSummary(plan.prevSha);
  printNextSteps(plan.effectChanged);
}

if (process.argv[1] === import.meta.filename) {
  main();
}
