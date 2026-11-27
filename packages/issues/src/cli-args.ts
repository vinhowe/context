// Minimal flag parser for the issues CLI (no external dependencies).

export interface ParsedArgs {
  positional: string[];
  flags: Map<string, string[]>;
  bools: Set<string>;
}

const BOOL_FLAGS = new Set(["later", "json", "all", "push", "pull", "help", "h"]);

function pushFlag(flags: Map<string, string[]>, key: string, val: string): void {
  flags.set(key, [...(flags.get(key) ?? []), val]);
}

function consumeFlag(argv: readonly string[], index: number, out: ParsedArgs): number {
  const stripped = (argv[index] ?? "").replace(/^--?/, "");
  const eq = stripped.indexOf("=");
  if (eq >= 0) {
    pushFlag(out.flags, stripped.slice(0, eq), stripped.slice(eq + 1));
    return index;
  }
  if (BOOL_FLAGS.has(stripped)) {
    out.bools.add(stripped);
    return index;
  }
  const next = argv[index + 1];
  if (next !== undefined && !next.startsWith("--")) {
    pushFlag(out.flags, stripped, next);
    return index + 1;
  }
  out.bools.add(stripped);
  return index;
}

export function parseArgs(argv: readonly string[]): ParsedArgs {
  const out: ParsedArgs = { positional: [], flags: new Map(), bools: new Set() };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i] ?? "";
    if (!token.startsWith("-") || token === "-") out.positional.push(token);
    else i = consumeFlag(argv, i, out);
  }
  return out;
}

export const flagOne = (args: ParsedArgs, name: string): string | undefined => args.flags.get(name)?.at(-1);
export const flagAll = (args: ParsedArgs, name: string): string[] => args.flags.get(name) ?? [];
export const hasFlag = (args: ParsedArgs, name: string): boolean => args.bools.has(name) || args.flags.has(name);
