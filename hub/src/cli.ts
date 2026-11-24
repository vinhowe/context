// pnpm -C hub cli <command>, on the hub's directory (HUB_DIR, default ~/.local/share/note-hub):
//   seed <events.jsonl>   start an empty hub's log from a file of events, in its order (the
//                         translated log, apps/sidebar/docs/vocabulary.md); refuses a hub with any
//   copy <dir>            a copy of the log, consistent while the hub runs, as a new hub in <dir>
//                         (its own name: scripts/dev-hub.sh reset --prod)
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "./sqlite.js";
import { EventStore } from "./store.js";

const dir = process.env.HUB_DIR ?? join(homedir(), ".local/share/note-hub");
const [command, arg] = process.argv.slice(2);
const say = (line: string) => console.log(`[hub] ${line}`);

function seed(file: string): void {
  const store = new EventStore(dir, say);
  if (store.seq > 0) throw new Error(`${dir} has ${String(store.seq)} events already: seed only an empty hub`);
  const lines = readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l.trim());
  const events: unknown[] = lines.map((l) => JSON.parse(l) as unknown);
  for (let i = 0; i < events.length; i += 1000) store.accept(events.slice(i, i + 1000));
  say(`seeded ${String(store.seq)} of ${String(events.length)} from ${file}`);
  store.close();
}

function copy(to: string): void {
  mkdirSync(to, { recursive: true });
  rmSync(join(to, "hub.db"), { force: true });
  const db = new DatabaseSync(join(dir, "hub.db"));
  db.prepare("vacuum into ?").run(join(to, "hub.db"));
  db.close();
  const fresh = new DatabaseSync(join(to, "hub.db"));
  fresh.exec("delete from meta where key = 'hub'"); // (named afresh when it starts: another log)
  fresh.close();
  say(`copied ${dir} to ${to}`);
}

if (command === "seed" && arg) seed(arg);
else if (command === "copy" && arg) copy(arg);
else {
  console.error("pnpm -C hub cli seed <events.jsonl> | copy <dir>");
  process.exitCode = 2;
}
