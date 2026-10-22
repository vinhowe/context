// The thread hook for Claude Code: every message you send is time in a thread (UserPromptSubmit:
// answer.ts says how). Run on any other event (a machine set up when Claude waiting on you was
// said too: dropped 2026-10-21), it does nothing. Run by Node as TypeScript: `node
// --experimental-strip-types hook.ts`, the hook's input as JSON on stdin, the answer as JSON on
// stdout (nothing: let it through).
import { answer } from "./answer.ts";
import { isRecord } from "./common.ts";

let raw = "";
for await (const chunk of process.stdin) raw += String(chunk);
let input: unknown;
try {
  input = JSON.parse(raw);
} catch {
  input = null;
}
if (!isRecord(input) || input.hook_event_name === "UserPromptSubmit" || input.hook_event_name === undefined) {
  const out = await answer(input, process.env);
  if (Object.keys(out).length) process.stdout.write(JSON.stringify(out));
}
