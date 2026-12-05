// Where the report's data comes from: a device's usage files (over ssh, as the diagnostics hook
// reads photon's errors, or from a folder), and the hub's event log here on neutron. Everything
// read is checked: a line that isn't what it should be is skipped and counted, never trusted.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import type * as NodeSqlite from "node:sqlite";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isFeature } from "../shared/features";
import type { Ev } from "../shared/model";
import { readCount, type Line, type Start } from "../shared/usage";

const USAGE_DIR = "~/Library/Logs/Context/usage";

/** A count for a feature the table doesn't have any more: kept apart, so nothing vanishes. */
interface Gone {
  f: string;
  m: string;
  n: number;
  d: string;
}

/** What a device has counted, as read: its counts (and ones for features the table no longer
 *  has), its starts, and the feature lists its builds had (by catalog hash). */
export interface Usage {
  lines: Line[];
  gone: Gone[];
  starts: Start[];
  catalogs: Map<string, string[]>;
  skipped: number;
}

export type Fetched = { text: string } | { missing: string } | { failed: string };

export const option = (argv: readonly string[], name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};

/** Run a read-only bash script on `host` over batch SSH (photon's login shell is fish). */
export function runSshBash(
  host: string,
  script: string,
  opts?: { connectTimeout?: number; maxBuffer?: number },
): { ok: true; stdout: string } | { ok: false; reason: string } {
  const args = ["-o", "BatchMode=yes", "-o", `ConnectTimeout=${String(opts?.connectTimeout ?? 4)}`, host, "bash", "-s"];
  const r = spawnSync("ssh", args, { input: script, encoding: "utf8", timeout: 30_000, maxBuffer: opts?.maxBuffer });
  if (r.error) return { ok: false, reason: r.error.message };
  if (r.status !== 0) return { ok: false, reason: r.stderr.trim() || "ssh failed" };
  return { ok: true, stdout: r.stdout };
}

/** photon's usage files, over ssh (read only; photon's login shell is fish, so bash runs it). */
export function fetchFrom(host: string): Fetched {
  const script = `d=${USAGE_DIR.replace("~", "$HOME")}; [ -d "$d" ] || { echo "@@none"; exit 0; }
for f in "$d"/*.jsonl; do [ -f "$f" ] && cat "$f"; done; exit 0`;
  const r = runSshBash(host, script, { connectTimeout: 3 });
  if (!r.ok) return { failed: r.reason };
  if (r.stdout.startsWith("@@none")) return { missing: `${host}:${USAGE_DIR}` };
  return { text: r.stdout };
}

/** Usage files in a folder here. */
export function readFolder(dir: string): Fetched {
  if (!existsSync(dir)) return { missing: dir };
  const files = readdirSync(dir).filter((n) => n.endsWith(".jsonl"));
  return { text: files.map((n) => readFileSync(join(dir, n), "utf8")).join("\n") };
}

const isObject = (x: unknown): x is object => typeof x === "object" && x !== null;
const NAME = /^[a-z]+(?:[.-][a-z]+)*$/;
const DEVICE = /^[\w.-]{1,64}$/;

function readStart(o: { m?: unknown; d?: unknown; start?: unknown }): Start | undefined {
  const { m, d, start } = o;
  return typeof m === "string" && typeof d === "string" && typeof start === "string" ? { m, d, start } : undefined;
}

function readCatalog(o: { catalog?: unknown; features?: unknown }): [string, string[]] | undefined {
  const { catalog, features } = o;
  if (typeof catalog !== "string" || !Array.isArray(features)) return undefined;
  return [catalog, (features as unknown[]).filter((f): f is string => typeof f === "string")];
}

const deviceOf = (o: { d?: unknown }): string | undefined =>
  typeof o.d === "string" && DEVICE.test(o.d) ? o.d : undefined;

function readGone(o: { f?: unknown; d?: unknown }): Gone | undefined {
  const { f } = o;
  const c = readCount({ ...o, f: "undo" }); // (checked as if it were a feature we have)
  const d = deviceOf(o);
  return c && d && typeof f === "string" && NAME.test(f) && !isFeature(f) ? { f, m: c.m, n: c.n, d } : undefined;
}

/** Each kind of line, read into the usage if it's one (in this order). */
const READERS: ((o: object, u: Usage) => boolean)[] = [
  (o, u) => {
    const c = readCount(o);
    const d = deviceOf(o);
    if (c && d) u.lines.push({ ...c, d });
    return !!(c && d);
  },
  (o, u) => {
    const c = readCatalog(o);
    if (c) u.catalogs.set(...c);
    return !!c;
  },
  (o, u) => {
    const s = readStart(o);
    if (s) u.starts.push(s);
    return !!s;
  },
  (o, u) => {
    const g = readGone(o);
    if (g) u.gone.push(g);
    return !!g;
  },
];

function readLine(raw: unknown, u: Usage): void {
  if (!isObject(raw) || !READERS.some((read) => read(raw, u))) u.skipped++;
}

export function parseUsage(text: string): Usage {
  const u: Usage = { lines: [], gone: [], starts: [], catalogs: new Map(), skipped: 0 };
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      readLine(JSON.parse(line), u);
    } catch {
      u.skipped++;
    }
  }
  return u;
}

/** The hub's event log: the facts every device made. The model skips what it doesn't know. */
/** The facts in a hub's database (`hub.db`) or a file of them, one to a line. */
export function readEvents(file: string): Ev[] | { missing: string } {
  if (!existsSync(file)) return { missing: file };
  const out: Ev[] = [];
  const lines = file.endsWith(".db") ? hubLines(file) : readFileSync(file, "utf8").split("\n");
  for (const line of lines) {
    try {
      const e: unknown = JSON.parse(line);
      if (isEvent(e)) out.push(e);
    } catch {
      /* a torn line */
    }
  }
  return out;
}

/** A hub's events, in its order, as the lines they'd be in a file (read only). */
function hubLines(file: string): string[] {
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof NodeSqlite;
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db
      .prepare("select body from events order by seq")
      .all()
      .flatMap((r) => (typeof r.body === "string" ? [r.body] : []));
  } finally {
    db.close();
  }
}

function isEvent(e: unknown): e is Ev {
  if (!isObject(e)) return false;
  const o: { id?: unknown; at?: unknown; type?: unknown; device?: unknown; data?: unknown } = e;
  return [o.id, o.at, o.type, o.device].every((x) => typeof x === "string") && isObject(o.data);
}
