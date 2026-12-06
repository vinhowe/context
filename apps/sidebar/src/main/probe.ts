// Host-level probing primitives for the sidebar stats dashboard: reads local `~/.ssh/config`
// aliases (without network traffic), probes local mounts via `fs.statfs`, probes local memory
// (Linux `/proc/meminfo` or macOS `sysctl` + `vm_stat`), and batches disk + memory over one SSH call.
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { readFile, statfs } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { normalizeMount, type DiskTargetConfig } from "$shared/stats";
import {
  parseMemOutput,
  parseMultiMountProbe,
  parseSshConfigText,
  type ParsedDf,
  type ParsedMemory,
} from "$shared/stats-parse";

const execFileAsync = promisify(execFile);

const SSH_TIMEOUT_MS = 5_000;
const LOCAL_MEM_TIMEOUT_MS = 3_000;
const BYTES_PER_GIB = 1024 * 1024 * 1024;

const DARWIN_MEM_SNIPPET =
  'printf "MEMSIZE:%s\\n" "$(sysctl -n hw.memsize 2>/dev/null)"; printf "SWAP:%s\\n" "$(sysctl -n vm.swapusage 2>/dev/null)"; vm_stat 2>/dev/null';
const REMOTE_MEM_SNIPPET = `if [ -r /proc/meminfo ]; then cat /proc/meminfo; else ${DARWIN_MEM_SNIPPET}; fi`;

function expandHome(p: string): string {
  return p.startsWith("~/") ? join(homedir(), p.slice(2)) : p;
}

function expandIncludePattern(pattern: string, baseDir: string): string[] {
  const target = pattern.startsWith("~") || pattern.startsWith("/") ? expandHome(pattern) : resolve(baseDir, pattern);
  if (!target.includes("*")) return existsSync(target) ? [target] : [];
  const dir = dirname(target);
  const glob = target.slice(dir.length + 1);
  const regex = new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);
  try {
    return readdirSync(dir)
      .filter((name) => regex.test(name))
      .map((name) => join(dir, name));
  } catch {
    return [];
  }
}

/** Read concrete SSH aliases locally from `~/.ssh/config` (zero network traffic; UI opt-in list only). */
export function readConfiguredSshAliases(sshConfigPath = join(homedir(), ".ssh", "config")): string[] {
  const aliases: string[] = [];
  const seen = new Set<string>();
  const visitedFiles = new Set<string>();
  const visit = (file: string): void => {
    const abs = resolve(file);
    if (visitedFiles.has(abs) || !existsSync(abs)) return;
    visitedFiles.add(abs);
    let text = "";
    try {
      text = readFileSync(abs, "utf8");
    } catch {
      return;
    }
    const parsed = parseSshConfigText(text);
    for (const host of parsed.hosts) {
      if (!seen.has(host)) {
        seen.add(host);
        aliases.push(host);
      }
    }
    const base = dirname(abs);
    for (const inc of parsed.includes) {
      for (const child of expandIncludePattern(inc, base)) visit(child);
    }
  };
  visit(sshConfigPath);
  return aliases;
}

export async function probeLocalMount(mount: string): Promise<ParsedDf | null> {
  try {
    const st = await statfs(mount);
    const totalBytes = st.blocks * st.bsize;
    const availBytes = st.bavail * st.bsize;
    if (!Number.isFinite(totalBytes) || totalBytes <= 0 || availBytes < 0) return null;
    const totalGb = Number((totalBytes / BYTES_PER_GIB).toFixed(2));
    const availGb = Number((availBytes / BYTES_PER_GIB).toFixed(2));
    const usedPct = Number(Math.min(100, Math.max(0, ((totalBytes - availBytes) / totalBytes) * 100)).toFixed(1));
    return { totalGb, availGb, usedPct };
  } catch {
    return null;
  }
}

export async function probeLocalMemory(): Promise<ParsedMemory | null> {
  try {
    if (process.platform === "linux") {
      return parseMemOutput(await readFile("/proc/meminfo", "utf8"));
    }
    if (process.platform === "darwin") {
      const { stdout } = await execFileAsync("/bin/sh", ["-c", DARWIN_MEM_SNIPPET], {
        timeout: LOCAL_MEM_TIMEOUT_MS,
        killSignal: "SIGKILL",
        maxBuffer: 256 * 1024,
      });
      return parseMemOutput(stdout);
    }
    return null;
  } catch {
    return null;
  }
}

function buildRemoteHostCommand(mounts: readonly string[], includeMemory: boolean): string {
  const parts = ["hostname -s 2>/dev/null || hostname"];
  for (const mount of mounts) {
    const safe = normalizeMount(mount);
    parts.push(`printf '===MOUNT:%s\\n' '${safe}'`, `df -kP '${safe}' 2>/dev/null || true`);
  }
  if (includeMemory) {
    parts.push("printf '===MEM\\n'", REMOTE_MEM_SNIPPET);
  }
  return parts.join("; ");
}

export interface RemoteHostProbeResult {
  alias: string;
  hostname: string;
  mounts: Record<string, ParsedDf>;
  memory: ParsedMemory | null;
}

export async function probeSshHost(
  alias: string,
  mounts: readonly string[],
  includeMemory: boolean,
): Promise<RemoteHostProbeResult | null> {
  try {
    const { stdout } = await execFileAsync(
      "ssh",
      [
        "-o",
        "BatchMode=yes",
        "-o",
        "ConnectTimeout=3",
        "-o",
        "RequestTTY=no",
        "-o",
        "RemoteCommand=none",
        "-T",
        "-n",
        alias,
        buildRemoteHostCommand(mounts, includeMemory),
      ],
      { timeout: SSH_TIMEOUT_MS, killSignal: "SIGKILL", maxBuffer: 512 * 1024 },
    );
    const parsed = parseMultiMountProbe(stdout);
    if (!parsed) return null;
    return { alias, hostname: parsed.hostname, mounts: parsed.mounts, memory: parsed.memory };
  } catch {
    return null;
  }
}

export interface HostPlanEntry {
  host: string;
  mounts: string[];
  labels: Map<string, string>;
  includeMemory: boolean;
}

export function buildAllowlistPlan(
  targets: readonly DiskTargetConfig[],
  memoryHosts: readonly string[],
): HostPlanEntry[] {
  const byHost = new Map<string, { mounts: Set<string>; labels: Map<string, string>; includeMemory: boolean }>();
  const ensure = (host: string) => {
    let entry = byHost.get(host);
    if (!entry) {
      entry = { mounts: new Set<string>(), labels: new Map<string, string>(), includeMemory: false };
      byHost.set(host, entry);
    }
    return entry;
  };
  for (const target of targets) {
    if (target.host === "local") continue;
    const entry = ensure(target.host);
    entry.mounts.add(target.mount);
    if (target.label) entry.labels.set(target.mount, target.label);
  }
  for (const host of memoryHosts) {
    if (host === "local") continue;
    ensure(host).includeMemory = true;
  }
  return [...byHost.entries()].map(([host, v]) => ({
    host,
    mounts: [...v.mounts],
    labels: v.labels,
    includeMemory: v.includeMemory,
  }));
}

export async function mapPool<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const worker = async (): Promise<void> => {
    while (nextIndex < items.length) {
      const idx = nextIndex++;
      const item = items[idx];
      if (item !== undefined) results[idx] = await fn(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
