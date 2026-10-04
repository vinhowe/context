// `pnpm check`: everything that keeps the repo honest, run in parallel, each with its time (about
// eight seconds with warm caches). The pre-push hook runs it. The renderer's behavior test is not
// in here: it takes half a minute, so it's run on purpose (`pnpm test:behavior`).
import { spawn } from "node:child_process";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const TASKS: [name: string, command: string, args: string[]][] = [
  ["types", "pnpm", ["-s", "-r", "typecheck"]],
  ["types/scripts", "pnpm", ["exec", "tsc", "-p", "."]],
  ["lint", "pnpm", ["-s", "lint"]],
  ["format", "pnpm", ["-s", "format:check"]],
  ["knip", "pnpm", ["-s", "knip"]],
  ["size", "node", ["scripts/check-size.ts"]],
  ["tests", "pnpm", ["-s", "-r", "test"]],
];

interface Result {
  name: string;
  ok: boolean;
  ms: number;
  output: string;
}

function run([name, command, args]: (typeof TASKS)[number]): Promise<Result> {
  const start = performance.now();
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd: ROOT, env: { ...process.env, FORCE_COLOR: "0" } });
    let output = "";
    child.stdout.on("data", (d: Buffer) => (output += d.toString()));
    child.stderr.on("data", (d: Buffer) => (output += d.toString()));
    child.on("close", (code) => {
      resolve({ name, ok: code === 0, ms: performance.now() - start, output });
    });
  });
}

const results = await Promise.all(TASKS.map(run));
for (const r of results.filter((x) => !x.ok)) console.log(`\n---- ${r.name} ----\n${r.output.trim()}`);
console.log("");
for (const r of results) console.log(`${r.ok ? "ok  " : "FAIL"}  ${r.name.padEnd(13)} ${(r.ms / 1000).toFixed(1)}s`);
process.exitCode = results.every((r) => r.ok) ? 0 : 1;
