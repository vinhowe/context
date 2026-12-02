#!/usr/bin/env node
// Compile a Phosphor raw/duotone SVG into a 2.5D Studio Icon entry in packages/ui/src/icons/.
// Usage:
//   node scripts/add-icon.ts <name> <phosphor-slug> [--group core|canvas|app] [--secondary 1,2] [--tertiary 3] [--inspect]
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

type IconTier = 1 | 2 | 3;
type GroupName = "core" | "canvas" | "status" | "workspace";

interface ParsedEl {
  idx: number;
  tag: string;
  attrs: Record<string, string>;
}

const GROUP_FILE: Readonly<Record<GroupName, string>> = {
  core: "packages/ui/src/icons/core-icons.ts",
  canvas: "packages/ui/src/icons/canvas-icons.ts",
  status: "packages/ui/src/icons/status-icons.ts",
  workspace: "packages/ui/src/icons/workspace-icons.ts",
};

const fmt = (n: number): string => {
  const s = n.toFixed(2).replace(/\.?0+$/, "");
  return s === "-0" ? "0" : s;
};

function parseAttrs(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const m of raw.matchAll(/([a-zA-Z0-9:-]+)="([^"]*)"/g)) {
    if (m[1] && m[2] !== undefined) attrs[m[1]] = m[2];
  }
  return attrs;
}

function parseSvgElements(svg: string): ParsedEl[] {
  const out: ParsedEl[] = [];
  let idx = 0;
  for (const m of svg.matchAll(/<(path|line|rect|circle|ellipse|polyline|polygon)\b([^>]*?)\/>/g)) {
    const tag = m[1];
    const attrs = parseAttrs(m[2] ?? "");
    const cur = idx++;
    if (!tag || attrs.opacity === "0.2") continue;
    if (tag === "rect" && attrs.width === "256" && attrs.height === "256") continue;
    out.push({ idx: cur, tag, attrs });
  }
  return out;
}

function rectToPath(a: Record<string, string>): string {
  const x = Number(a.x ?? 0);
  const y = Number(a.y ?? 0);
  const w = Number(a.width ?? 0);
  const h = Number(a.height ?? 0);
  const rx = Math.min(Number(a.rx ?? 0), w / 2, h / 2);
  if (rx < 0.2) return `M${fmt(x)},${fmt(y)}H${fmt(x + w)}V${fmt(y + h)}H${fmt(x)}Z`;
  return (
    `M${fmt(x + rx)},${fmt(y)}H${fmt(x + w - rx)}A${fmt(rx)},${fmt(rx)},0,0,1,${fmt(x + w)},${fmt(y + rx)}` +
    `V${fmt(y + h - rx)}A${fmt(rx)},${fmt(rx)},0,0,1,${fmt(x + w - rx)},${fmt(y + h)}` +
    `H${fmt(x + rx)}A${fmt(rx)},${fmt(rx)},0,0,1,${fmt(x)},${fmt(y + h - rx)}` +
    `V${fmt(y + rx)}A${fmt(rx)},${fmt(rx)},0,0,1,${fmt(x + rx)},${fmt(y)}Z`
  );
}

function ellipseToPath(cx: number, cy: number, rx: number, ry: number): string {
  return `M${fmt(cx - rx)},${fmt(cy)}A${fmt(rx)},${fmt(ry)},0,1,0,${fmt(cx + rx)},${fmt(cy)}A${fmt(rx)},${fmt(ry)},0,1,0,${fmt(cx - rx)},${fmt(cy)}Z`;
}

function polyToPath(points: string, close: boolean): string {
  const nums = points.match(/[-+]?(?:\d+\.?\d*|\.\d+)/g)?.map(Number) ?? [];
  const pts: string[] = [];
  for (let i = 0; i + 1 < nums.length; i += 2) pts.push(`${fmt(nums[i] ?? 0)},${fmt(nums[i + 1] ?? 0)}`);
  return `M${pts.join("L")}${close ? "Z" : ""}`;
}

const TAG_CONVERTERS: Readonly<Record<string, (a: Record<string, string>) => string>> = {
  path: (a) => a.d ?? "",
  line: (a) => `M${fmt(Number(a.x1))},${fmt(Number(a.y1))}L${fmt(Number(a.x2))},${fmt(Number(a.y2))}`,
  rect: rectToPath,
  circle: (a) => ellipseToPath(Number(a.cx), Number(a.cy), Number(a.r), Number(a.r)),
  ellipse: (a) => ellipseToPath(Number(a.cx), Number(a.cy), Number(a.rx), Number(a.ry)),
  polyline: (a) => polyToPath(a.points ?? "", false),
  polygon: (a) => polyToPath(a.points ?? "", true),
};

function parseIndexSet(arg: string | undefined): Set<number> {
  if (!arg) return new Set();
  return new Set(
    arg
      .split(",")
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n)),
  );
}

function readFlag(argv: readonly string[], flag: string): string | undefined {
  const idx = argv.indexOf(flag);
  return idx >= 0 ? argv[idx + 1] : undefined;
}

function parseCli(argv: readonly string[]) {
  const pos: string[] = [];
  const valueFlags = new Set(["--group", "--secondary", "--tertiary"]);
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i] ?? "";
    if (valueFlags.has(tok)) i++;
    else if (!tok.startsWith("-")) pos.push(tok);
  }
  const rawGroup = readFlag(argv, "--group");
  const group: GroupName =
    rawGroup === "core" || rawGroup === "canvas" || rawGroup === "status" || rawGroup === "workspace"
      ? rawGroup
      : "workspace";
  return {
    name: pos[0],
    slug: pos[1],
    group,
    secondary: parseIndexSet(readFlag(argv, "--secondary")),
    tertiary: parseIndexSet(readFlag(argv, "--tertiary")),
    inspect: argv.includes("--inspect"),
  };
}

const isDot = (el: ParsedEl): boolean => el.tag === "circle" && !el.attrs.stroke && Number(el.attrs.r ?? 99) <= 16;

function resolveTier(idx: number, secondary: ReadonlySet<number>, tertiary: ReadonlySet<number>): IconTier {
  if (tertiary.has(idx)) return 3;
  return secondary.has(idx) ? 2 : 1;
}

function buildEntryLine(
  name: string,
  elements: readonly ParsedEl[],
  secondary: ReadonlySet<number>,
  tertiary: ReadonlySet<number>,
): string {
  const strokes: [string, IconTier][] = [];
  const dots: [number, number, number, IconTier][] = [];

  for (const el of elements) {
    const tier = resolveTier(el.idx, secondary, tertiary);
    if (isDot(el)) {
      dots.push([Number(el.attrs.cx), Number(el.attrs.cy), Number(el.attrs.r), tier]);
      continue;
    }
    if (el.attrs.transform) throw new Error(`Element #${el.idx} (${el.tag}) has a transform; bake coordinates first.`);
    const convert = TAG_CONVERTERS[el.tag];
    if (convert) strokes.push([convert(el.attrs), tier]);
  }
  strokes.sort((a, b) => b[1] - a[1]);
  const parts: string[] = [];
  if (strokes.length > 0)
    parts.push(`strokes: [${strokes.map(([d, t]) => `[${JSON.stringify(d)}, ${t}]`).join(", ")}]`);
  if (dots.length > 0) parts.push(`dots: [${dots.map(([cx, cy, r, t]) => `[${cx}, ${cy}, ${r}, ${t}]`).join(", ")}]`);
  const key = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(name) ? name : JSON.stringify(name);
  return `  ${key}: { ${parts.join(", ")} },`;
}

function insertIntoModule(filePath: string, name: string, entryLine: string): void {
  const src = readFileSync(filePath, "utf8");
  const keyRe = new RegExp(`^\\s*(?:${name}|"${name}")\\s*:`, "m");
  if (keyRe.test(src)) throw new Error(`Icon "${name}" already exists in ${filePath}.`);
  const marker = "} as const satisfies Record<string, IconDef>;";
  const idx = src.lastIndexOf(marker);
  if (idx < 0) throw new Error(`Could not locate closing marker in ${filePath}`);
  writeFileSync(filePath, `${src.slice(0, idx)}${entryLine}\n${src.slice(idx)}`);
}

async function main(): Promise<void> {
  const opts = parseCli(process.argv.slice(2));
  if (!opts.name || !opts.slug) {
    console.error(
      "Usage: node scripts/add-icon.ts <name> <phosphor-slug> [--group core|canvas|app] [--secondary 1,2] [--tertiary 3] [--inspect]",
    );
    process.exit(1);
  }
  const url = `https://raw.githubusercontent.com/phosphor-icons/core/main/raw/duotone/${opts.slug}-duotone.svg`;
  const resp = await fetch(url, { headers: { "User-Agent": "note-agent" } });
  if (!resp.ok) throw new Error(`Failed to fetch ${url}: HTTP ${resp.status}`);
  const elements = parseSvgElements(await resp.text());
  if (opts.inspect) {
    for (const el of elements) console.log(`  #${el.idx} <${el.tag}> ${JSON.stringify(el.attrs)}`);
    return;
  }
  const entryLine = buildEntryLine(opts.name, elements, opts.secondary, opts.tertiary);
  insertIntoModule(resolve(process.cwd(), GROUP_FILE[opts.group]), opts.name, entryLine);
  console.log(`Added "${opts.name}" (${opts.slug}) -> ${GROUP_FILE[opts.group]}`);
}

void main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
