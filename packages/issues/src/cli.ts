#!/usr/bin/env node
// Short, low-token CLI entry for both humans and AI agents (`pnpm issue <cmd>`).
import { hasFlag, parseArgs, type ParsedArgs } from "./cli-args.ts";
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
import { IssueStore, resolveIssuesDir } from "./store.ts";
import type { IssueStatus } from "./types.ts";

const HELP = `Usage: pnpm issue <command> [args]

  ready [--app X] [--tag T] [--json]                     Unblocked open work
  list [--status S] [--app X] [--tag T] [--all] [--json] List issues (default: active)
  vq | verify-queue [--app X] [--json]                   Topologically ordered verify queue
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
