#!/usr/bin/env node
// Short, low-token CLI entry for both humans and AI agents (`pnpm issue <cmd>`).
import {
  cmdAdd,
  cmdApplyCopy,
  cmdAttach,
  cmdBlock,
  cmdList,
  cmdNote,
  cmdShow,
  cmdSync,
  cmdTransition,
  type CliEnv,
} from "./cli-commands.ts";
import { cmdReview } from "./review.ts";
import { IssueStore, resolveIssuesDir } from "./store.ts";
import type { IssueStatus } from "./types.ts";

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

function parseArgs(argv: readonly string[]): ParsedArgs {
  const out: ParsedArgs = { positional: [], flags: new Map(), bools: new Set() };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i] ?? "";
    if (!token.startsWith("-") || token === "-") out.positional.push(token);
    else i = consumeFlag(argv, i, out);
  }
  return out;
}

export function flagOne(args: ParsedArgs, name: string): string | undefined {
  return args.flags.get(name)?.at(-1);
}

export function flagAll(args: ParsedArgs, name: string): string[] {
  return args.flags.get(name) ?? [];
}

export function hasFlag(args: ParsedArgs, name: string): boolean {
  return args.bools.has(name) || args.flags.has(name);
}

const HELP = `Usage: pnpm issue <command> [args]

  ready [--app X] [--tag T] [--json]                     Unblocked open work
  list [--status S] [--app X] [--tag T] [--all] [--json] List issues (default: active)
  vq | verify-queue [--app X] [--tag T] [--json]         Topologically ordered verify queue
    [--against <ref>]                                    Compare recorded commits with local history (read only)
  review [--app X] [--tag T] [--against <ref>] [--html [path]] [--json]
                                                         Batched surface-grouped verification review pack
  show <id> [--json]                                     Full issue detail & image paths
  add "<title>" [--body <text|->] [--body-file <path>] [--app X] [--tag T]...
                                                         Create an issue (--later parks ideas)
                [--later] [--blocked-by ID]... [--parent ID] [--from ID] [--commit SHA] [--attach FILE]...
  claim <id> [--branch B] [--note <text|->] [--note-file <path>]
                                                         Mark in_progress for this worktree
  verify | done <id> --note <text|-> [--commit SHA] [--allow-unmerged] [--attach FILE --caption "after"]... [--proof "<evidence>"]
                                                         Agent default: mark ready to verify (requires note + proof + main commit)
  reject <id> [--note <text|->] [--note-file <path>]      Fail verification (verify -> open)
  close <id> [--note <text|->] [--note-file <path>] [--commit SHA]
                                                         Mark closed (verified / user-approved)
  dismiss <id> [--note <text|->] [--note-file <path>]    Mark dismissed (won't-do)
  reopen <id> [--note <text|->] [--note-file <path>]     Move closed/dismissed/later -> open
  promote <id>                                           Move later -> open
  block <id> <blocker-id>                                Add blocked-by dependency
  unblock <id> <blocker-id>                              Remove blocked-by dependency
  note <id> <text|-> | --note-file <path> [--commit SHA] Append a Markdown note
  attach <id> <file> [--caption "..."]                   Attach an image file
  apply-copy [catalog.toml]                              Apply remote copy approvals to catalog
  sync [--pull] [--push]                                 Snapshot ops.jsonl to refs/heads/issues`;

const STATUS_COMMANDS: Partial<Record<string, IssueStatus>> = {
  claim: "in_progress",
  verify: "verify",
  done: "verify",
  reject: "open",
  close: "closed",
  dismiss: "dismissed",
  reopen: "open",
  promote: "open",
};

const HANDLERS: Partial<Record<string, (env: CliEnv, args: ParsedArgs) => number>> = {
  ready: (env, args) => cmdList(env, args, "ready"),
  list: (env, args) => cmdList(env, args, "list"),
  vq: (env, args) => cmdList(env, args, "vq"),
  "verify-queue": (env, args) => cmdList(env, args, "vq"),
  review: cmdReview,
  show: cmdShow,
  add: cmdAdd,
  block: (env, args) => cmdBlock(env, args, false),
  unblock: (env, args) => cmdBlock(env, args, true),
  note: cmdNote,
  attach: cmdAttach,
  "apply-copy": cmdApplyCopy,
  sync: cmdSync,
};

function dispatch(env: CliEnv, cmd: string, args: ParsedArgs): number {
  const handler = HANDLERS[cmd];
  if (handler) return handler(env, args);
  const nextStatus = STATUS_COMMANDS[cmd];
  if (nextStatus) return cmdTransition(env, args, nextStatus, cmd);
  env.err(`unknown command "${cmd}"\n\n${HELP}`);
  return 1;
}

const wantsHelp = (cmd: string, args: ParsedArgs): boolean =>
  cmd === "help" || cmd === "--help" || cmd === "-h" || hasFlag(args, "help") || hasFlag(args, "h");

export interface RunCliOptions {
  cwd?: string;
  dir?: string;
  out?: (s: string) => void;
  err?: (s: string) => void;
  stdin?: string | (() => string);
}

function stdinReader(stdin?: string | (() => string)): (() => string) | undefined {
  if (stdin === undefined) return undefined;
  return typeof stdin === "function" ? stdin : () => stdin;
}

export function runCli(argv: readonly string[], opts: RunCliOptions = {}): number {
  const cwd = opts.cwd ?? process.cwd();
  const [cmd = "help", ...rest] = argv;
  const args = parseArgs(rest);
  const out = opts.out ?? ((s: string) => console.log(s));
  const err = opts.err ?? ((s: string) => console.error(s));
  const readStdin = stdinReader(opts.stdin);
  if (wantsHelp(cmd, args)) {
    out(HELP);
    return 0;
  }
  return dispatch(
    { store: new IssueStore(opts.dir ?? resolveIssuesDir(cwd)), cwd, out, err, ...(readStdin ? { readStdin } : {}) },
    cmd,
    args,
  );
}

const scriptPath = process.argv[1] ?? "";
if (scriptPath.endsWith("cli.ts") || scriptPath.endsWith("cli.js")) process.exitCode = runCli(process.argv.slice(2));
