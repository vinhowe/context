// Crash report inspector (`pnpm crashes`): reads structured crash bundles, recent errors.jsonl
// entries, raw macOS .ips crash reports, and Crashpad minidump counts from photon over SSH
// (read-only) or from a local directory (`--from <dir>`).
//
//   pnpm crashes                  photon's recent crashes and errors
//   pnpm crashes --from <dir>     read from a local logs dir (expects crashes/, errors.jsonl, ips/)
//   pnpm crashes --host <name>    read from another macOS host
//   pnpm crashes --limit <n>      number of recent crashes to display (default 10)
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { matchesAppIps, parseCrashBundle, parseIpsReport, type BuildMeta, type CrashBundle } from "$shared/crashes";

interface ErrorLine {
  readonly at: string;
  readonly source: string;
  readonly level: string;
  readonly message: string;
  readonly where?: string;
}

interface CrashData {
  readonly bundles: readonly CrashBundle[];
  readonly errors: readonly ErrorLine[];
  readonly ipsReports: readonly { readonly at: string; readonly name: string; readonly text: string }[];
  readonly minidumpCount: number;
}

type FetchResult = { readonly ok: true; readonly data: CrashData } | { readonly ok: false; readonly reason: string };

const DEFAULT_LIMIT = 10;
const SEP = "@@CTX_CRASH_SEP@@";

function option(argv: readonly string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

function parseErrorLine(line: string): ErrorLine | null {
  try {
    const raw: unknown = JSON.parse(line);
    if (typeof raw !== "object" || raw === null) return null;
    const o = raw as Record<string, unknown>;
    if (typeof o.at !== "string" || typeof o.source !== "string" || typeof o.message !== "string") return null;
    return {
      at: o.at,
      source: o.source,
      level: typeof o.level === "string" ? o.level : "error",
      message: o.message,
      ...(typeof o.where === "string" ? { where: o.where } : {}),
    };
  } catch {
    return null;
  }
}

function parseErrorsJsonl(text: string): ErrorLine[] {
  return text
    .split("\n")
    .filter((l) => l.trim().length > 0)
    .flatMap((l) => {
      const parsed = parseErrorLine(l);
      return parsed ? [parsed] : [];
    });
}

function parseBundleTexts(texts: readonly string[]): CrashBundle[] {
  return texts.flatMap((t) => {
    try {
      const parsed = parseCrashBundle(JSON.parse(t) as unknown);
      return parsed ? [parsed] : [];
    } catch {
      return [];
    }
  });
}

function readLocalDir(dir: string): FetchResult {
  if (!existsSync(dir)) return { ok: false, reason: `${dir} does not exist` };
  const crashesDir = join(dir, "crashes");
  const bundleTexts = existsSync(crashesDir)
    ? readdirSync(crashesDir)
        .filter((n) => n.endsWith(".json"))
        .sort()
        .map((n) => readFileSync(join(crashesDir, n), "utf8"))
    : [];
  const errorsPath = join(dir, "errors.jsonl");
  const errors = existsSync(errorsPath) ? parseErrorsJsonl(readFileSync(errorsPath, "utf8")) : [];
  const ipsDir = join(dir, "ips");
  const ipsReports = existsSync(ipsDir)
    ? readdirSync(ipsDir)
        .filter(matchesAppIps)
        .map((name) => {
          const full = join(ipsDir, name);
          return { at: new Date(statSync(full).mtimeMs).toISOString(), name, text: readFileSync(full, "utf8") };
        })
    : [];
  const dumpsDir = join(dir, "minidumps");
  const minidumpCount = existsSync(dumpsDir) ? readdirSync(dumpsDir).filter((n) => n.endsWith(".dmp")).length : 0;
  return { ok: true, data: { bundles: parseBundleTexts(bundleTexts), errors, ipsReports, minidumpCount } };
}

function remoteScript(limit: number): string {
  return `
LOGS="$HOME/Library/Logs/Context"
REPORTS="$HOME/Library/Logs/DiagnosticReports"
DUMPS="$HOME/Library/Application Support/Context/Crashpad/completed"
echo "${SEP}BUNDLES"
if [ -d "$LOGS/crashes" ]; then
  for f in $(ls -1t "$LOGS/crashes"/*.json 2>/dev/null | head -n ${String(limit)}); do
    echo "${SEP}ITEM"
    cat "$f"
  done
fi
echo "${SEP}ERRORS"
[ -f "$LOGS/errors.jsonl" ] && tail -n 200 "$LOGS/errors.jsonl"
echo "${SEP}IPS"
if [ -d "$REPORTS" ]; then
  for f in $(ls -1t "$REPORTS"/Context*.ips "$REPORTS"/Electron*.ips 2>/dev/null | head -n ${String(limit)}); do
    echo "${SEP}IPS_ITEM:$(basename "$f"):$(date -r "$f" -u +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || echo unknown)"
    cat "$f"
  done
fi
echo "${SEP}DUMPS"
if [ -d "$DUMPS" ]; then ls -1 "$DUMPS"/*.dmp 2>/dev/null | wc -l | tr -d ' '; else echo 0; fi
`;
}

function parseRemoteSections(stdout: string): CrashData {
  const section = (tag: string, next?: string): string => {
    const start = stdout.indexOf(`${SEP}${tag}\n`);
    if (start < 0) return "";
    const from = start + SEP.length + tag.length + 1;
    const end = next ? stdout.indexOf(`${SEP}${next}\n`, from) : stdout.length;
    return stdout.slice(from, end >= 0 ? end : stdout.length);
  };
  const bundleTexts = section("BUNDLES", "ERRORS")
    .split(`${SEP}ITEM\n`)
    .map((s) => s.trim())
    .filter(Boolean);
  const errors = parseErrorsJsonl(section("ERRORS", "IPS"));
  const ipsReports = section("IPS", "DUMPS")
    .split(`${SEP}IPS_ITEM:`)
    .filter(Boolean)
    .map((chunk) => {
      const nl = chunk.indexOf("\n");
      const header = nl >= 0 ? chunk.slice(0, nl) : chunk;
      const colon = header.indexOf(":");
      const name = colon >= 0 ? header.slice(0, colon) : header;
      const at = colon >= 0 ? header.slice(colon + 1) : "unknown";
      return { name, at, text: nl >= 0 ? chunk.slice(nl + 1) : "" };
    });
  const minidumpCount = Number(section("DUMPS").trim()) || 0;
  return { bundles: parseBundleTexts(bundleTexts), errors, ipsReports, minidumpCount };
}

function fetchRemote(host: string, limit: number): FetchResult {
  const r = spawnSync("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=4", host, "bash", "-s"], {
    input: remoteScript(limit),
    encoding: "utf8",
    timeout: 30_000,
    maxBuffer: 16 << 20,
  });
  if (r.error) return { ok: false, reason: r.error.message };
  if (r.status !== 0) return { ok: false, reason: r.stderr.trim() || "ssh failed" };
  return { ok: true, data: parseRemoteSections(r.stdout) };
}

function formatBuild(build?: BuildMeta): string {
  if (!build?.commit && !build?.branch) return "";
  const sha = build.commit ? build.commit.slice(0, 8) : "?";
  const branch = build.branch ? `${build.branch}@` : "";
  return ` [${branch}${sha}${build.dirty ? " dirty" : ""}]`;
}

function formatBundle(b: CrashBundle): string[] {
  const lines = [`  ${b.at}  [${b.kind}]${formatBuild(b.build)}  ${b.message}`];
  if (b.where) lines.push(`    where: ${b.where}`);
  if (b.stack) {
    for (const frame of b.stack.split("\n").slice(0, 6)) lines.push(`    ${frame}`);
  }
  if (b.breadcrumbs?.length) {
    lines.push("    last breadcrumbs:");
    for (const bc of b.breadcrumbs.slice(-5)) lines.push(`      ${bc.at} [${bc.cat}] ${bc.msg}`);
  }
  return lines;
}

function formatIpsFallback(data: CrashData, limit: number): string[] {
  const covered = new Set(data.bundles.map((b) => b.where?.split("/").pop()).filter(Boolean));
  const fresh = data.ipsReports.filter((r) => !covered.has(r.name)).slice(0, limit);
  if (!fresh.length) return [];
  const out = ["", `Uncaptured macOS .ips reports (${String(fresh.length)}):`];
  for (const r of fresh) {
    const parsed = parseIpsReport(r.name, r.text);
    if (!parsed) continue;
    out.push(`  ${r.at}  ${r.name}  ${parsed.message}`);
    for (const frame of parsed.stack.split("\n").slice(0, 6)) out.push(`    ${frame}`);
  }
  return out;
}

function formatErrorGroups(errors: readonly ErrorLine[]): string[] {
  const recentErrors = errors.filter((e) => e.level === "error");
  if (!recentErrors.length) return ["", "Recent errors.jsonl: none"];
  const counts = new Map<string, { count: number; lastAt: string; sample: ErrorLine }>();
  for (const e of recentErrors) {
    const key = `${e.source}:${e.message.slice(0, 120)}`;
    const prev = counts.get(key);
    counts.set(key, { count: (prev?.count ?? 0) + 1, lastAt: e.at, sample: e });
  }
  const ranked = [...counts.values()].sort((a, b) => b.lastAt.localeCompare(a.lastAt)).slice(0, 10);
  const out = ["", `Recent errors.jsonl (${String(recentErrors.length)} error lines, top ${String(ranked.length)}):`];
  for (const g of ranked) {
    const where = g.sample.where ? ` (${g.sample.where})` : "";
    out.push(`  ${String(g.count).padStart(3)}x  ${g.lastAt}  [${g.sample.source}] ${g.sample.message}${where}`);
  }
  return out;
}

export function crashesReport(argv: readonly string[]): string[] {
  const host = option(argv, "--host") ?? "photon";
  const from = option(argv, "--from");
  const limit = Math.max(1, Number(option(argv, "--limit")) || DEFAULT_LIMIT);
  const res = from ? readLocalDir(from) : fetchRemote(host, limit);
  const where = from ?? host;
  if (!res.ok) return [`Couldn't read crash reports from ${where} (${res.reason}).`];

  const { data } = res;
  const bundles = [...data.bundles].sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
  const out: string[] = [
    `Crash report for ${where} (${String(data.bundles.length)} bundles, ${String(data.ipsReports.length)} .ips, ${String(data.minidumpCount)} minidumps)`,
  ];
  if (bundles.length) {
    out.push("", `Recent crash bundles (newest ${String(bundles.length)}):`);
    for (const b of bundles) out.push(...formatBundle(b));
  } else {
    out.push("", "No structured crash bundles recorded yet.");
  }
  out.push(...formatIpsFallback(data, limit));
  out.push(...formatErrorGroups(data.errors));
  return out;
}
