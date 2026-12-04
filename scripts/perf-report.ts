#!/usr/bin/env -S node --experimental-strip-types
/**
 * Print commit-over-commit hitch telemetry from `canvas-server` (`/api/perf/summary`).
 *
 * Usage:
 *   pnpm perf [--board <id>] [--platform web|sidebar|ipad] [--commit <sha>] [--limit <n>] [--url <server>]
 */

const USAGE = [
  "Usage: pnpm perf [options]",
  "  --board <id>       Filter beacons by board_id (e.g. dev:perf-stress, agentic-3d-demo-lab)",
  "  --platform <name>  Filter by platform (web, sidebar, ipad)",
  "  --commit <sha>     Filter by git commit prefix",
  "  --limit <n>        Max recent beacons to inspect (default: 200, max: 2000)",
  "  --url <server>     canvas-server base URL (default: $CANVAS_SERVER_URL or http://127.0.0.1:4511)",
  "",
  "Canvas profiling & A/B optimization loop:",
  "  1. Baseline:  pnpm perf --board <id>   (or open ?board=dev:perf-stress / ?board=dev:perf-stress-mega)",
  "  2. Live HUD:  window.__canvasPerf.summary() / .snapshot() / .hitches() + window.__canvasGpu()",
  "  3. A/B slot:  just canvas-dev-use <worktree> --build   (swap canvas-dev.tailnet.ts.net to this worktree)",
  "  4. Drive/CDP: node scripts/cdp.ts <port> ... on photon, or interact on physical iPad",
  "  5. Compare:   pnpm perf --board <id>   (beacons auto-flush on idle to /api/perf)",
].join("\n");

if (process.argv.includes("--help") || process.argv.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}

interface HitchSample {
  gap_ms: number;
  input_ms: number;
  cpu_ms: number;
  wasm_ms: number;
  gpu_ms: number;
  gesture: string;
  zoom: number;
  loaf_script?: string;
  render_phase?: string;
}

interface GroupSummary {
  commit: string;
  platform: string;
  beacons: number;
  total_active_sec: number;
  p50_hitch_ms_per_sec: number;
  p95_hitch_ms_per_sec: number;
  max_worst_1s_hitch_ms_per_sec: number;
  p95_frame_ms: number;
  p95_input_ms: number;
  p95_cpu_ms: number;
  p95_gpu_ms: number;
  p95_gpu_exec_ms?: number;
  gpu_errors?: number;
  failed_live_uploads?: number;
  last_gpu_error?: string;
  gpu_pass_breakdown?: string;
  worst_hitches: HitchSample[];
}

function parseFlag(name: string): string | undefined {
  const idx = process.argv.indexOf(name);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

const baseUrl = (parseFlag("--url") ?? process.env.CANVAS_SERVER_URL ?? "http://127.0.0.1:4511").replace(/\/$/, "");
const params = new URLSearchParams();
const platform = parseFlag("--platform");
const commit = parseFlag("--commit");
const board = parseFlag("--board");
const limit = parseFlag("--limit");
if (platform) params.set("platform", platform);
if (commit) params.set("commit", commit);
if (board) params.set("board_id", board);
if (limit) params.set("limit", limit);

const url = `${baseUrl}/api/perf/summary${params.size > 0 ? `?${params.toString()}` : ""}`;
const res = await fetch(url);
if (!res.ok) {
  console.error(`Failed to fetch ${url}: HTTP ${res.status}`);
  process.exit(1);
}
const data = (await res.json()) as { total_beacons: number; groups: GroupSummary[] };
if (data.groups.length === 0) {
  console.log(`No perf beacons recorded yet at ${url}. Run \`pnpm perf --help\` for the profiling loop.`);
  process.exit(0);
}

console.log(`Perf telemetry (${data.total_beacons} beacons from ${baseUrl}):\n`);
for (const g of data.groups) {
  const gpuExecTag = (g.p95_gpu_exec_ms ?? 0) > 0 ? `  gpuExec=${g.p95_gpu_exec_ms}ms` : "";
  const errTag =
    (g.gpu_errors ?? 0) > 0 || (g.failed_live_uploads ?? 0) > 0
      ? `  gpuErr=${g.gpu_errors ?? 0} uploadFail=${g.failed_live_uploads ?? 0}`
      : "";
  console.log(
    `${g.commit.slice(0, 8)}  ${g.platform.padEnd(8)}  n=${String(g.beacons).padEnd(3)}  active=${g.total_active_sec}s  ` +
      `hitch=${g.p50_hitch_ms_per_sec}/${g.p95_hitch_ms_per_sec} ms/s (worst1s ${g.max_worst_1s_hitch_ms_per_sec})  ` +
      `p95=${g.p95_frame_ms}ms  in=${g.p95_input_ms}ms  cpu=${g.p95_cpu_ms}ms  gpu=${g.p95_gpu_ms}ms${gpuExecTag}${errTag}`,
  );
  if (g.last_gpu_error) console.log(`   ! lastGpuError: ${g.last_gpu_error}`);
  if (g.gpu_pass_breakdown) console.log(`   ⏱ ${g.gpu_pass_breakdown}`);
  for (const h of g.worst_hitches.slice(0, 3)) {
    const phase = h.render_phase ? ` [${h.render_phase}]` : "";
    const loaf = h.loaf_script ? ` loaf=${h.loaf_script}` : "";
    console.log(
      `   ↳ ${h.gesture || "other"} ${h.gap_ms.toFixed(1)}ms (in ${h.input_ms.toFixed(1)}, cpu ${h.cpu_ms.toFixed(1)}, wasm ${h.wasm_ms.toFixed(1)}, gpu ${h.gpu_ms.toFixed(1)}${phase}, z=${h.zoom.toFixed(2)}${loaf})`,
    );
  }
}
