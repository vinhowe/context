// Pure multi-platform target derivation and AND-conjunction aggregation for verify statuses.
import { execFileSync } from "node:child_process";
import type { Issue } from "@context/issues";
import type { VerifyBuildState } from "@context/issues/client";

export type { VerifyBuildState };

const APP_ORDER = ["sidebar", "canvas-web", "canvas-ipad"] as const;
const DEFAULT_CANONICAL_WEB_PORTS = new Set(["5175"]);

function configuredCanonicalWebPorts(): ReadonlySet<string> {
  const raw = process.env.CONTEXT_CANONICAL_WEB_PORTS?.trim();
  if (!raw) return DEFAULT_CANONICAL_WEB_PORTS;
  const ports = raw
    .split(",")
    .map((p) => p.trim())
    .filter((p) => /^\d+$/.test(p));
  return ports.length > 0 ? new Set(ports) : DEFAULT_CANONICAL_WEB_PORTS;
}

function parseOriginUrl(raw: string): URL | null {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

function configuredCanonicalHostSuffixes(): readonly string[] {
  const raw = process.env.CONTEXT_CANONICAL_HOST_SUFFIXES?.trim();
  const extra = raw
    ? raw
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
    : [];
  return [".ts.net", ...extra];
}

function isCanonicalHttpsOrigin(url: URL): boolean {
  const defaultPort = url.port === "" || url.port === "443";
  const host = url.hostname.toLowerCase();
  return defaultPort && configuredCanonicalHostSuffixes().some((suffix) => host.endsWith(suffix));
}

function isCanonicalLoopbackOrigin(url: URL, canonicalWebPorts: ReadonlySet<string>): boolean {
  const host = url.hostname.toLowerCase();
  return (host === "127.0.0.1" || host === "localhost") && canonicalWebPorts.has(url.port);
}

/**
 * Guard against ephemeral side-port worktree servers (e.g. `http://127.0.0.1:5213` from `pnpm shot`
 * or temporary dev tabs) overwriting canonical `canvas-web` deployments on Hub.
 * Native/CLI posts with no browser origin are always accepted.
 */
export function isCanonicalDeploymentOrigin(
  app: string,
  origin: string | undefined,
  canonicalWebPorts: ReadonlySet<string> = configuredCanonicalWebPorts(),
): boolean {
  if (normalizeDeploymentApp(app) !== "canvas-web") return true;
  const raw = origin?.trim();
  if (!raw) return true;
  const parsed = parseOriginUrl(raw);
  if (!parsed) return false;
  if (parsed.protocol === "https:") return isCanonicalHttpsOrigin(parsed);
  if (parsed.protocol === "http:") return isCanonicalLoopbackOrigin(parsed, canonicalWebPorts);
  return false;
}

/** Normalize app identifiers to deployment buckets (`sidebar`, `canvas-web`, `canvas-ipad`). */
export function normalizeDeploymentApp(app: string): string {
  const clean = app.trim().toLowerCase();
  if (clean === "canvas-ipad" || clean === "ipad") return "canvas-ipad";
  if (clean === "canvas" || clean === "canvas-web") return "canvas-web";
  if (clean === "sidebar" || clean === "agents" || clean === "sidebar-writing") return "sidebar";
  return clean;
}

function appFromTag(tag: string): string | null {
  const clean = tag.trim().toLowerCase();
  if (clean === "canvas-ipad" || clean === "ipad") return "canvas-ipad";
  if (clean === "canvas" || clean === "canvas-web") return "canvas-web";
  if (clean === "sidebar" || clean === "agents" || clean === "sidebar-writing") return "sidebar";
  return null;
}

function appFromPath(filePath: string): string | null {
  if (filePath.startsWith("apps/canvas-ipad/")) return "canvas-ipad";
  if (filePath.startsWith("apps/canvas-web/")) return "canvas-web";
  if (
    filePath.startsWith("apps/sidebar/") ||
    filePath.startsWith("packages/agents/") ||
    filePath.startsWith("packages/editor/")
  ) {
    return "sidebar";
  }
  return null;
}

function appRank(app: string): number {
  const idx = APP_ORDER.indexOf(app as (typeof APP_ORDER)[number]);
  return idx >= 0 ? idx : APP_ORDER.length;
}

function sortApps(apps: Iterable<string>): string[] {
  return [...new Set(apps)].sort((a, b) => appRank(a) - appRank(b) || a.localeCompare(b));
}

/**
 * Inspect a commit's touched file paths in git and map them to deployable app buckets.
 * Returns `null` when git cannot resolve the commit (missing git dir or unknown SHA).
 */
export function readCommitApps(gitDir: string, sha: string): string[] | null {
  try {
    const out = execFileSync(
      "git",
      ["--git-dir", gitDir, "diff-tree", "--root", "--no-commit-id", "--name-only", "-r", "-m", "--first-parent", sha],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    const apps: string[] = [];
    for (const line of out.split("\n")) {
      const app = appFromPath(line.trim());
      if (app) apps.push(app);
    }
    return sortApps(apps);
  } catch {
    return null;
  }
}

/**
 * Read the one-line commit subject for a SHA from git.
 * Returns `null` when git cannot resolve the commit.
 */
export function readCommitSubject(gitDir: string, sha: string): string | null {
  try {
    const out = execFileSync("git", ["--git-dir", gitDir, "show", "-s", "--format=%s", sha], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return out.length > 0 ? out : null;
  } catch {
    return null;
  }
}

/** Collect all unique deployable target apps affected by an issue in deterministic order. */
export function deriveTargetApps(issue: Pick<Issue, "app" | "tags">, commitApps: readonly string[]): string[] {
  const found: string[] = [];
  if (issue.app) {
    const normalized = normalizeDeploymentApp(issue.app);
    if (normalized) found.push(normalized);
  }
  for (const tag of issue.tags) {
    const app = appFromTag(tag);
    if (app) found.push(app);
  }
  for (const app of commitApps) found.push(app);
  if (found.length === 0) return ["sidebar"];
  return sortApps(found);
}

/** Combine per-target states with weakest-link (AND) semantics. */
export function overallVerifyState(targets: readonly { readonly state: VerifyBuildState }[]): VerifyBuildState {
  if (targets.some((t) => t.state === "not_deployed")) return "not_deployed";
  if (targets.some((t) => t.state === "staged")) return "staged";
  if (targets.some((t) => t.state === "unknown")) return "unknown";
  return "live";
}

/** Pick the representative target for top-level metadata (`targetApp`, SHAs, device). */
export function pickPrimaryTarget<T extends { readonly app: string; readonly state: VerifyBuildState }>(
  targets: readonly T[],
  overall: VerifyBuildState,
  preferredApp: string | null,
): T | undefined {
  if (overall !== "live") {
    return targets.find((t) => t.state === overall) ?? targets[0];
  }
  if (preferredApp) {
    const matched = targets.find((t) => t.app === preferredApp);
    if (matched) return matched;
  }
  return targets[0];
}
