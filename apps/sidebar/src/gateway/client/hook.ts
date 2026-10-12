// A Claude Code hook (UserPromptSubmit): every message you send is time in a thread
// (answer.ts says how). Run by Node as TypeScript: `node --experimental-strip-types hook.ts`,
// the prompt as JSON on stdin, the answer as JSON on stdout (nothing: let it through).
import { answer } from "./answer.ts";

let raw = "";
for await (const chunk of process.stdin) raw += String(chunk);
let input: unknown;
try {
  input = JSON.parse(raw);
} catch {
  input = null;
}
const out = await answer(input, process.env);
if (Object.keys(out).length) process.stdout.write(JSON.stringify(out));
