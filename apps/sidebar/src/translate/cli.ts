// pnpm translate-log <old events.jsonl> <out dir>: the old log into vocabulary 2 (translate.ts),
// written as <out>/events.jsonl and <out>/looks.jsonl, and what became of each type, said.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { translate } from "./translate";

const [from, to] = process.argv.slice(2);
if (!from || !to) throw new Error("pnpm translate-log <old events.jsonl> <out dir>");

const old: unknown[] = [];
for (const line of readFileSync(from, "utf8").split("\n")) {
  if (!line.trim()) continue;
  try {
    old.push(JSON.parse(line));
  } catch {
    old.push(null); // a torn line: counted as unreadable
  }
}
const t = translate(old);
mkdirSync(to, { recursive: true });
const lines = (fs: readonly object[]) => fs.map((f) => JSON.stringify(f) + "\n").join("");
writeFileSync(join(to, "events.jsonl"), lines(t.log));
writeFileSync(join(to, "looks.jsonl"), lines(t.looks));
console.log(`${String(old.length)} old facts: ${String(t.log.length)} in the log, ${String(t.looks.length)} looks`);
for (const [type, what] of Object.entries(t.report).sort(([a], [b]) => a.localeCompare(b)))
  console.log(
    `  ${type.padEnd(10)} ${Object.entries(what)
      .map(([w, n]) => `${w} ${String(n)}`)
      .join(", ")}`,
  );
