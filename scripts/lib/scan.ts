// Shared zero-dependency source scanning, masking, and declarative regex-rule engine
// for check-design.ts and check-invariants.ts.

export interface LintFinding<R extends string = string> {
  readonly file: string;
  readonly line: number;
  readonly rule: R;
  readonly subject: string;
  readonly message: string;
}

type MaskTarget = "source" | "comments" | "allComments" | "strings" | "markup" | "css";

export interface ScanContext<R extends string = string> {
  readonly file: string;
  readonly source: string;
  readonly lines: readonly string[];
  readonly starts: readonly number[];
  readonly isIgnored: (line: number, rule: R) => boolean;
  readonly out: LintFinding<R>[];
  readonly view: (target: MaskTarget) => string;
}

export interface RegexRule<R extends string = string> {
  readonly rule: R;
  readonly re: RegExp;
  readonly match?: (file: string) => boolean;
  readonly target?: MaskTarget;
  readonly filter?: (m: RegExpExecArray, text: string, ctx: ScanContext<R>, line: number) => boolean;
  readonly subject: string | ((m: RegExpExecArray) => string);
  readonly message: string | ((m: RegExpExecArray) => string);
}

export const blank = (m: string): string => m.replace(/[^\n]/g, " ");
export const maskBlockComments = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, blank);
export const maskHtmlComments = (s: string): string => s.replace(/<!--[\s\S]*?-->/g, blank);
export const maskComments = (s: string): string => maskBlockComments(s).replace(/\/\/[^\n]*/g, blank);
export const maskAllComments = (s: string): string => maskHtmlComments(maskComments(s));

function maskCommentsAndStrings(source: string): string {
  const replace = (m: string): string =>
    (m.startsWith('"') || m.startsWith("'")) && m.length >= 2 ? `${m[0]}${" ".repeat(m.length - 2)}${m[0]}` : blank(m);
  return source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, replace);
}

function maskTemplateNonMarkup(source: string): string {
  return maskHtmlComments(source)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, blank)
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, blank);
}

/** Return 0-based byte offsets of each line start for fast offset -> 1-based line lookup. */
export function buildLineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

export function lineAt(starts: readonly number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((starts[mid] ?? 0) <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

/** Find the index of the matching closing delimiter starting at `openIdx`, or -1 if unbalanced. */
export function findBalanced(src: string, openIdx: number, open: string, close: string): number {
  let depth = 1;
  for (let i = openIdx + 1; i < src.length; i++) {
    const ch = src[i];
    if (ch === open) depth++;
    else if (ch === close && --depth === 0) return i;
  }
  return -1;
}

const DESIGN_IGNORE_RE = /design-ignore(?::\s*([a-z0-9,/\s-]+))?/i;
const INVARIANT_IGNORE_RE = /invariant-ignore:\s*([a-z0-9,/\s-]+?)\s+--\s+([a-zA-Z0-9])/i;

function matchesRuleList(list: string, rule: string, short: string): boolean {
  const items = list.split(/[,\s]+/).map((s) => s.trim());
  return items.includes(rule) || items.includes(short);
}

function lineHasIgnore(raw: string, rule: string, short: string, kind: "design" | "invariant"): boolean {
  const m = (kind === "design" ? DESIGN_IGNORE_RE : INVARIANT_IGNORE_RE).exec(raw);
  if (!m) return false;
  const list = m[1]?.trim();
  return kind === "design" && !list ? true : Boolean(list && matchesRuleList(list, rule, short));
}

export function isLineIgnored(
  lines: readonly string[],
  line: number,
  rule: string,
  kind: "design" | "invariant",
): boolean {
  const short = rule.slice(rule.indexOf("/") + 1);
  return [line - 1, line - 2].some((idx) => {
    const raw = lines[idx];
    return Boolean(raw && lineHasIgnore(raw, rule, short, kind));
  });
}

function computeView(source: string, target: MaskTarget): string {
  switch (target) {
    case "source":
      return source;
    case "comments":
      return maskComments(source);
    case "allComments":
      return maskAllComments(source);
    case "strings":
      return maskCommentsAndStrings(source);
    case "markup":
      return maskTemplateNonMarkup(source);
    case "css":
      return maskBlockComments(source);
  }
}

export function createScanContext<R extends string>(
  file: string,
  source: string,
  kind: "design" | "invariant",
): ScanContext<R> {
  const lines = source.split("\n");
  const starts = buildLineStarts(source);
  const views = new Map<MaskTarget, string>();
  const view = (target: MaskTarget): string => {
    const cached = views.get(target);
    if (cached !== undefined) return cached;
    const next = computeView(source, target);
    views.set(target, next);
    return next;
  };
  return {
    file,
    source,
    lines,
    starts,
    isIgnored: (line, rule) => isLineIgnored(lines, line, rule, kind),
    out: [],
    view,
  };
}

export function pushFinding<R extends string>(ctx: ScanContext<R>, hit: Omit<LintFinding<R>, "file">): void {
  if (ctx.isIgnored(hit.line, hit.rule)) return;
  ctx.out.push({ file: ctx.file, ...hit });
}

function runOneRule<R extends string>(ctx: ScanContext<R>, spec: RegexRule<R>, text: string, base: number): void {
  for (const m of text.matchAll(spec.re)) {
    const line = lineAt(ctx.starts, base + m.index);
    if (spec.filter && !spec.filter(m, text, ctx, line)) continue;
    pushFinding(ctx, {
      line,
      rule: spec.rule,
      subject: typeof spec.subject === "function" ? spec.subject(m) : spec.subject,
      message: typeof spec.message === "function" ? spec.message(m) : spec.message,
    });
  }
}

export function runRegexRules<R extends string>(
  ctx: ScanContext<R>,
  rules: readonly RegexRule<R>[],
  slice?: { readonly text: string; readonly baseOffset: number },
): void {
  for (const spec of rules) {
    if (spec.match && !spec.match(ctx.file)) continue;
    const text = slice ? slice.text : ctx.view(spec.target ?? "comments");
    runOneRule(ctx, spec, text, slice?.baseOffset ?? 0);
  }
}
