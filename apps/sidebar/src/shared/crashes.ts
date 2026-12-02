// Shared crash-reporting schema and pure parsers (macOS .ips reports, CrashBundle JSON,
// active-session sentinels, and rolling breadcrumbs) used by both main/diag.ts and report/crashes.ts.

const IPS_NAME_RE = /^(Context|Electron).*\.ips$/;
const FRAMES = 12;
const MAX_BREADCRUMBS = 40;

export interface BuildMeta {
  readonly commit: string | null;
  readonly branch: string | null;
  readonly dirty: boolean;
}

export interface Breadcrumb {
  readonly at: string;
  readonly cat: string;
  readonly msg: string;
}

export type CrashKind =
  "ips" | "minidump" | "unclean-exit" | "renderer-gone" | "child-gone" | "uncaught-exception" | "unhandled-rejection";

export interface CrashBundle {
  readonly at: string;
  readonly kind: CrashKind;
  readonly message: string;
  readonly stack?: string;
  readonly where?: string;
  readonly build?: BuildMeta;
  readonly process?: {
    readonly electron?: string;
    readonly node?: string;
    readonly platform: string;
    readonly arch: string;
    readonly pid: number;
  };
  readonly breadcrumbs?: readonly Breadcrumb[];
}

export interface CrashSummary {
  readonly kind: "ips" | "minidump";
  readonly message: string;
  readonly stack: string;
  readonly where: string;
}

export interface SessionRecord {
  readonly pid: number;
  readonly startedAt: string;
  readonly clean: boolean;
  readonly endedAt?: string;
  readonly build?: BuildMeta;
  readonly breadcrumbs: readonly Breadcrumb[];
}

interface IpsFrame {
  imageIndex?: number;
  symbol?: string;
  imageOffset?: number;
}

interface IpsReport {
  procName?: string;
  exception?: { type?: string; signal?: string; codes?: string };
  termination?: { namespace?: string; indicator?: string; reasons?: string[] };
  asi?: Record<string, string[]>;
  faultingThread?: number;
  threads?: { name?: string; frames?: IpsFrame[] }[];
  usedImages?: { name?: string }[];
}

const VALID_KINDS = new Set<string>([
  "ips",
  "minidump",
  "unclean-exit",
  "renderer-gone",
  "child-gone",
  "uncaught-exception",
  "unhandled-rejection",
]);

/** Fixed-size rolling ring of recent lifecycle/IPC/UI events attached to crash bundles. */
export class BreadcrumbRing {
  private readonly items: Breadcrumb[] = [];
  private readonly max: number;

  constructor(max = MAX_BREADCRUMBS) {
    this.max = max;
  }

  push(cat: string, msg: string, at = new Date().toISOString()): void {
    this.items.push({ at, cat, msg });
    if (this.items.length > this.max) this.items.splice(0, this.items.length - this.max);
  }

  snapshot(): readonly Breadcrumb[] {
    return this.items.slice();
  }
}

export function matchesAppIps(filename: string): boolean {
  return IPS_NAME_RE.test(filename);
}

function formatTermination(term?: IpsReport["termination"]): string {
  if (!term) return "";
  const parts = [term.namespace, term.indicator, ...(term.reasons ?? [])].filter(Boolean);
  return parts.length ? ` (${parts.join(", ")})` : "";
}

function formatAsi(asi?: Record<string, string[]>): string {
  if (!asi) return "";
  const lines = Object.entries(asi).flatMap(([k, vals]) => (Array.isArray(vals) ? vals.map((v) => `${k}: ${v}`) : []));
  return lines.slice(0, 3).join("\n");
}

function formatIpsStack(ips: IpsReport): string {
  const thread = ips.threads?.[ips.faultingThread ?? 0];
  const header = thread?.name ? `thread: ${thread.name}` : "";
  const asi = formatAsi(ips.asi);
  const frameLine = (f: IpsFrame) =>
    `${ips.usedImages?.[f.imageIndex ?? -1]?.name ?? "?"} ${f.symbol ?? `+${String(f.imageOffset ?? "?")}`}`;
  const frames = (thread?.frames ?? []).slice(0, FRAMES).map(frameLine).join("\n");
  return [header, asi, frames].filter(Boolean).join("\n");
}

/** Parse one macOS .ips crash report (line 1 JSON header + JSON body). */
export function parseIpsReport(path: string, text: string): CrashSummary | null {
  try {
    const nl = text.indexOf("\n");
    const body = nl >= 0 ? text.slice(nl + 1) : text;
    const ips = JSON.parse(body) as IpsReport;
    const proc = ips.procName ? `[${ips.procName}] ` : "";
    const exc = [ips.exception?.type ?? "?", ips.exception?.signal ?? ""].filter(Boolean).join(" ");
    const term = formatTermination(ips.termination);
    return {
      kind: "ips",
      message: `previous run crashed: ${proc}${exc}${term}`.trim(),
      stack: formatIpsStack(ips),
      where: path,
    };
  } catch {
    return null;
  }
}

function isBreadcrumb(v: unknown): v is Breadcrumb {
  if (typeof v !== "object" || v === null) return false;
  const o = v as Record<string, unknown>;
  return typeof o.at === "string" && typeof o.cat === "string" && typeof o.msg === "string";
}

function parseBuildMeta(raw: unknown): BuildMeta | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const o = raw as Record<string, unknown>;
  return {
    commit: typeof o.commit === "string" ? o.commit : null,
    branch: typeof o.branch === "string" ? o.branch : null,
    dirty: o.dirty === true,
  };
}

export function parseSessionRecord(raw: unknown): SessionRecord | null {
  if (typeof raw !== "object" || raw === null) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.pid !== "number" || typeof o.startedAt !== "string" || typeof o.clean !== "boolean") return null;
  const build = parseBuildMeta(o.build);
  const breadcrumbs = Array.isArray(o.breadcrumbs) ? o.breadcrumbs.filter(isBreadcrumb) : [];
  return {
    pid: o.pid,
    startedAt: o.startedAt,
    clean: o.clean,
    ...(typeof o.endedAt === "string" ? { endedAt: o.endedAt } : {}),
    ...(build ? { build } : {}),
    breadcrumbs,
  };
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function isCrashKind(value: unknown): value is CrashKind {
  return typeof value === "string" && VALID_KINDS.has(value);
}

function optionalBundleExtras(
  o: Record<string, unknown>,
): Pick<CrashBundle, "stack" | "where" | "build" | "breadcrumbs"> {
  const stack = optionalString(o.stack);
  const where = optionalString(o.where);
  const build = parseBuildMeta(o.build);
  const breadcrumbs = Array.isArray(o.breadcrumbs) ? o.breadcrumbs.filter(isBreadcrumb) : [];
  return {
    ...(stack ? { stack } : {}),
    ...(where ? { where } : {}),
    ...(build ? { build } : {}),
    ...(breadcrumbs.length ? { breadcrumbs } : {}),
  };
}

export function parseCrashBundle(raw: unknown): CrashBundle | null {
  if (typeof raw !== "object" || raw === null) return null;
  const o = raw as Record<string, unknown>;
  const at = optionalString(o.at);
  const message = optionalString(o.message);
  if (!at || !message || !isCrashKind(o.kind)) return null;
  return { at, kind: o.kind, message, ...optionalBundleExtras(o) };
}
