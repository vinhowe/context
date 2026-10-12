// Reading a prompt as the hook needs to: what it asks of the threads, if anything (#name at its
// start), and whether a person typed it at all.

export interface GoAsk {
  /** Names, outermost first. */
  path: string[];
  /** #/name: inside the session's thread. */
  relative: boolean;
  /** The last name was quoted: only a whole title finds a thread, else it's made. */
  exact: boolean;
  /** The rest of the prompt, for Claude. */
  rest: string;
}

// A name: "quoted, spaces allowed", or a bare word (no spaces, slashes or quotes).
const NAME = /^(?:"([^"\n]+)"|([^\s/"]+))/;

/** The names from `at` on, separated by slashes: where they end, and whether the last was quoted. */
function readPath(prompt: string, from: number): { path: string[]; exact: boolean; end: number } | null {
  const path: string[] = [];
  let at = from;
  for (;;) {
    const n = NAME.exec(prompt.slice(at));
    if (!n) return null;
    path.push((n[1] ?? n[2] ?? "").trim());
    at += n[0].length;
    if (prompt[at] !== "/") return { path, exact: n[1] !== undefined, end: at };
    at++;
  }
}

/** `#name`, `#"two words"`, `#/name` or `#parent/name` (deeper too) at the very start; null
 *  for anything else, a markdown heading ("# Title") or an issue number ("#123") included. */
export function readGo(prompt: string): GoAsk | null {
  const m = /^\s*#(?=\S)/.exec(prompt);
  if (!m) return null;
  const relative = prompt[m[0].length] === "/";
  const p = readPath(prompt, m[0].length + (relative ? 1 : 0));
  if (!p || p.path.every((n) => /^\d+$/.test(n))) return null;
  if (p.end < prompt.length && !/\s/.test(prompt.charAt(p.end))) return null;
  return { path: p.path, relative, exact: p.exact, rest: prompt.slice(p.end).trim() };
}

/** Sent by the app rather than typed: a background task's news, another session's message
 *  (they come as a tag). They neither need a thread nor move you into one. */
export const fromTheApp = (prompt: string): boolean => /^\s*<[a-z][\w-]*[\s>]/.test(prompt);

/** Run by a script (`claude -p`, the Agent SDK, CI), or turned off: the hook stays out of it.
 *  The entrypoint isn't documented, but every hook inherits it: "cli" in a terminal,
 *  "claude-desktop" in the app, "sdk-cli" under -p, "sdk-ts"/"sdk-py" from the SDK. */
export function scripted(env: NodeJS.ProcessEnv): boolean {
  const entry = env.CLAUDE_CODE_ENTRYPOINT ?? "";
  return (
    env.CLAUDE_THREAD === "off" ||
    env.CLAUDE_CODE_SESSION_ATTENDED === "0" ||
    entry.startsWith("sdk-") ||
    entry === "mcp" ||
    entry === "claude-code-github-action"
  );
}
