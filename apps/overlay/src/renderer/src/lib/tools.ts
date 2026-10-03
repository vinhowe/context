// Procedural (deterministic) tool-call summaries, à la Claude Code — derived from
// the command structure, no LLM. Codex runs everything via `bash -lc "<script>"`,
// so we unwrap that and map common verbs.

export function summarizeCommand(command: string[]): string {
  let script: string;
  const c0 = command[0] ?? "";
  if (command.length >= 3 && /(^|\/)(ba)?sh$/.test(c0) && command[1] === "-lc") {
    script = command[2] ?? "";
  } else {
    script = command.join(" ");
  }

  // Codex often wraps reads in guards (`if [ -f x ]; then sed … x`), so scan the
  // whole script for the real verb rather than just the first token.
  const file = (/[\w./-]+\.[A-Za-z0-9]+/.exec(script))?.[0];
  if (/\bapply_patch\b/.test(script)) return file ? `edit ${file}` : "edit file";
  if (/\b(sed|cat|nl|head|tail|bat|less|more)\b/.test(script)) return file ? `read ${file}` : "read file";
  if (/\b(rg|grep|ag|ack|find)\b/.test(script)) return "search";
  if (/\bls\b/.test(script)) return file ? `list ${file}` : "list";

  const first =
    script
      .split("\n")
      .map((s) => s.trim())
      .find(Boolean) ?? script.trim();
  return first.length > 56 ? first.slice(0, 56) + "…" : first;
}
