// Svelte 5 `$effect` safety invariants:
//   - invariant/no-async-in-raw-effect      forbids non-tick() async work in raw `$effect` (use `watch`, `{#await}`, or event handler)
//   - invariant/no-effect-self-mutation     flags raw `$effect` blocks that both read (outside `untrack`) and write the same `$state` var
import { buildLineStarts, lineAt } from "./design-scan.ts";
import { hasIgnoreComment, type InvariantProblem, maskCommentsAndStrings } from "./invariants-rules.ts";

const WATCH_PRIMITIVE_FILE = "packages/ui/src/watch.svelte.ts";
const RAW_EFFECT_RE = /(?<![.\w$])\$effect(?:\.pre)?\s*\(/g;
const STATE_DECL_RE = /\blet\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*\$state(?:\.raw)?\s*(?:<[^>]*>)?\s*\(/g;
const TICK_THEN_RE = /\btick\s*\(\s*\)\s*\.then\s*\(/g;
const ASYNC_IN_EFFECT_RE = /\.(?:then|catch|finally)\s*\(|\basync\b|\bawait\b|\bfetch\s*\(/;
const UNTRACK_CALL_RE = /(?<![.\w$])untrack\s*\(/g;

function isTestFile(file: string): boolean {
  return /(?:^|\/)[^/]+\.(?:test|spec)\.[cm]?ts$/.test(file);
}

function findMatchingParen(src: string, openParenIdx: number): number {
  let depth = 0;
  for (let i = openParenIdx; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return src.length;
}

function stripUntrackCalls(body: string): string {
  let out = "";
  let cursor = 0;
  for (const m of body.matchAll(UNTRACK_CALL_RE)) {
    const start = m.index;
    if (start < cursor) continue;
    out += body.slice(cursor, start);
    const openParen = start + m[0].length - 1;
    const end = findMatchingParen(body, openParen);
    out += " ".repeat(end - start);
    cursor = end;
  }
  return out + body.slice(cursor);
}

function collectStateVars(masked: string): string[] {
  const vars = new Set<string>();
  for (const m of masked.matchAll(STATE_DECL_RE)) {
    if (m[1]) vars.add(m[1]);
  }
  return [...vars];
}

function hasStateReadAndWrite(body: string, bodyWithoutUntrack: string, varName: string): boolean {
  const writeRe = new RegExp(`(?<![.\\w$])${varName}\\s*(?:[+\\-*/%&|^]?=(?!=)|\\+\\+|--)`);
  if (!writeRe.test(body)) return false;
  const withoutDirectWrites = bodyWithoutUntrack.replace(
    new RegExp(`(?<![.\\w$])${varName}\\s*=(?!=)`, "g"),
    "__WRITE__=",
  );
  const readRe = new RegExp(`(?<![.\\w$])${varName}(?![\\w$])`);
  return readRe.test(withoutDirectWrites);
}

interface EffectScanCtx {
  readonly file: string;
  readonly lines: readonly string[];
  readonly stateVars: readonly string[];
  readonly out: InvariantProblem[];
}

function checkEffectBlock(ctx: EffectScanCtx, line: number, subject: string, body: string): void {
  const withoutTick = body.replace(TICK_THEN_RE, "tick_flush(");
  if (ASYNC_IN_EFFECT_RE.test(withoutTick) && !hasIgnoreComment(ctx.lines, line, "invariant/no-async-in-raw-effect")) {
    ctx.out.push({
      file: ctx.file,
      line,
      rule: "invariant/no-async-in-raw-effect",
      subject,
      message:
        "Do not run async work inside a raw `$effect`; implicit reactive reads can run cleanup mid-flight and strand loading state. Use `watch(source, fn)` from `@context/ui`, `{#await}`, or an event handler.",
    });
  }
  if (ctx.stateVars.length === 0 || hasIgnoreComment(ctx.lines, line, "invariant/no-effect-self-mutation")) return;
  const withoutUntrack = stripUntrackCalls(body);
  for (const varName of ctx.stateVars) {
    if (!hasStateReadAndWrite(body, withoutUntrack, varName)) continue;
    ctx.out.push({
      file: ctx.file,
      line,
      rule: "invariant/no-effect-self-mutation",
      subject: varName,
      message: `Raw \`$effect\` both reads and writes \`$state\` variable \`${varName}\`, which can self-retrigger or cancel cleanup mid-flight. Use \`watch(source, fn)\` from \`@context/ui\`, wrap non-dependency reads in \`untrack()\`, or derive with \`$derived\`.`,
    });
  }
}

/** Lint Svelte 5 `$effect` blocks for async cleanup races and reactive self-mutation. */
export function lintSvelteEffectSafety(file: string, source: string): InvariantProblem[] {
  if (isTestFile(file) || file === WATCH_PRIMITIVE_FILE) return [];
  if (!file.endsWith(".svelte") && !file.endsWith(".svelte.ts")) return [];

  const masked = maskCommentsAndStrings(source);
  const starts = buildLineStarts(source);
  const ctx: EffectScanCtx = { file, lines: source.split("\n"), stateVars: collectStateVars(masked), out: [] };

  for (const m of masked.matchAll(RAW_EFFECT_RE)) {
    const line = lineAt(starts, m.index);
    const end = findMatchingParen(masked, m.index + m[0].length - 1);
    checkEffectBlock(ctx, line, m[0].replace(/\s*\($/, ""), masked.slice(m.index, end));
  }
  return ctx.out;
}
