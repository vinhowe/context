// Resolve inline, stdin (`-`), or file (`--<flag>-file`) text inputs for the issues CLI.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { flagOne, type ParsedArgs } from "./cli-args.ts";

export interface TextSourceEnv {
  cwd: string;
  readStdin?: () => string;
  err: (text: string) => void;
}

export type TextResult = { ok: true; value: string | undefined } | { ok: false };

function normalizeText(raw: string): string {
  return raw.replace(/\r\n/g, "\n").trim();
}

function readSource(env: TextSourceEnv, pathOrDash: string, label: string): TextResult {
  try {
    const raw =
      pathOrDash === "-"
        ? env.readStdin
          ? env.readStdin()
          : readFileSync(0, "utf8")
        : readFileSync(resolve(env.cwd, pathOrDash), "utf8");
    const value = normalizeText(raw);
    if (!value) {
      env.err(`${label} is empty`);
      return { ok: false };
    }
    return { ok: true, value };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    env.err(`failed to read ${label}: ${msg}`);
    return { ok: false };
  }
}

/** Resolve `--<flag> <text|->` or `--<flag>-file <path|->`. */
export function resolveTextFlag(env: TextSourceEnv, args: ParsedArgs, flag: string): TextResult {
  const inline = flagOne(args, flag);
  const file = flagOne(args, `${flag}-file`);
  if (inline !== undefined && file !== undefined) {
    env.err(`cannot combine --${flag} and --${flag}-file`);
    return { ok: false };
  }
  if (file !== undefined) return readSource(env, file, `--${flag}-file`);
  if (inline === undefined) return { ok: true, value: undefined };
  if (inline === "-") return readSource(env, "-", `--${flag}`);
  const value = normalizeText(inline);
  return { ok: true, value: value || undefined };
}

/** Resolve `note <id> <text|->`, `--note <text|->`, or `--note-file/--file <path|->`. */
export function resolveNoteArg(env: TextSourceEnv, args: ParsedArgs): TextResult {
  const file = flagOne(args, "note-file") ?? flagOne(args, "file");
  const noteFlag = flagOne(args, "note");
  const positional = args.positional.slice(1).join(" ").trim();
  const sources = [file !== undefined, noteFlag !== undefined, Boolean(positional)].filter(Boolean).length;
  if (sources > 1) {
    env.err("provide note text via one source only (positional, --note, or --note-file)");
    return { ok: false };
  }
  if (file !== undefined) return readSource(env, file, "--note-file");
  if (noteFlag !== undefined) {
    return noteFlag === "-"
      ? readSource(env, "-", "--note")
      : { ok: true, value: normalizeText(noteFlag) || undefined };
  }
  if (!positional) return { ok: true, value: undefined };
  return positional === "-" ? readSource(env, "-", "note") : { ok: true, value: normalizeText(positional) };
}

/** Pair each `--attach <file>` with its corresponding `--caption` (or reuse a single shared caption). */
export function resolveAttachmentInputs(args: ParsedArgs): { file: string; caption: string | undefined }[] {
  const files = args.flags.get("attach") ?? [];
  const captions = args.flags.get("caption") ?? [];
  return files.map((file, i) => ({
    file,
    caption: captions[i] ?? (captions.length === 1 ? captions[0] : undefined),
  }));
}

/** True when an attachment caption explicitly marks a "before"-only capture (not an "after" proof). */
export function isBeforeOnlyCaption(caption: string | undefined): boolean {
  if (!caption) return false;
  return /\bbefore\b/i.test(caption) && !/\bafter\b/i.test(caption);
}

/** True when at least one attachment in this verification round is not a "before"-only shot. */
export function hasRoundVisualProof(attachments: readonly { caption?: string | undefined }[]): boolean {
  return attachments.some((a) => !isBeforeOnlyCaption(a.caption));
}

export const VERIFY_NOTE_ERROR = 'verify requires --note "<summary>" (or --note - / --note-file <path>)';

export const VERIFY_PROOF_ERROR = [
  'verify requires proof for this round (prior or "before"-only attachments do not count):',
  '  - visible UI/render change: --attach <file> --caption "after"',
  '  - non-visual change: --proof "<how verified>" (e.g. test command or behavior check)',
].join("\n");
