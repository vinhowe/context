// Manual end-to-end smoke (fires a real Codex run — not a unit test).
//   pnpm --filter @note-agent/server exec tsx src/scheduler/smoke.ts
import { readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { config } from "../config.js";
import { Engine } from "../engine.js";
import { schedulerDeps } from "./factory.js";
import { runTick } from "./executor.js";

const spec = join(config.vaultDir, "_sched-spec.md");
const out = join(config.vaultDir, "_sched-out.md");

const SPEC = `---
wake: 2020-01-01T00:00:00Z
---
# scheduled smoke

Append a line "scheduled tick ok" to \`_sched-out.md\` (create it if missing).
Then set this note's wake to 2026-07-18T09:00:00Z so it doesn't fire again.
`;

async function main() {
  await writeFile(spec, SPEC, "utf8");
  await rm(out, { force: true });

  const engine = new Engine((msg) => {
    if (msg.type === "run.started") console.log(`  → run started: ${msg.run.notePath}`);
    if (msg.type === "run.updated") console.log(`  → run ${msg.run.status}`);
  });
  await engine.init();

  console.log("=== running one tick ===");
  const plan = await runTick(schedulerDeps(engine));
  console.log(
    "plan.fire:",
    plan.fire.map((f) => f.path),
  );

  console.log("=== results ===");
  console.log("_sched-out.md:", JSON.stringify(await readFile(out, "utf8").catch(() => "(missing)")));
  console.log("_sched-spec.md wake line:", /wake:.*/.exec(await readFile(spec, "utf8"))?.[0] ?? "(no wake)");

  await rm(spec, { force: true });
  await rm(out, { force: true });
  console.log("cleaned up");
  process.exit(0);
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
