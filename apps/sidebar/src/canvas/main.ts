// The Canvas sync, on neutron beside the hub (systemd: ops/canvas-sync.service): once an hour it
// reads your Canvas planner (read.ts: GET only) and writes to the hub what Canvas says that the
// log doesn't have yet (facts.ts: `canvas` facts only, as actor "canvas"). It reads only its own
// facts back, and never creates entries or threads, plans or puts off anything (docs/canvas.md).
// CANVAS_TOKEN (from the repo's .env, never logged or written anywhere), CANVAS_URL
// (https://lms.example.edu), HUB_URL (the prod hub), CANVAS_EVERY (minutes, 60).
import { LEAD_DAYS } from "../shared/canvas";
import { addDays, dayOf } from "../shared/plan";
import { HubLog } from "../gateway/log";
import { factsFor } from "./facts";
import { readPlanner, type Reach } from "./read";

/** Read further than what's shown, so an item whose due date moves a little isn't taken for gone
 *  (one moved past this is said to be gone, and said again when it comes into reach). */
const BEHIND_DAYS = 7;
const AHEAD_DAYS = 60;

async function once(log: HubLog, reach: Reach): Promise<void> {
  await log.pull();
  const today = dayOf(Date.now());
  const read = await readPlanner(reach, addDays(today, -BEHIND_DAYS), addDays(today, AHEAD_DAYS));
  const facts = factsFor(log.model, read, { from: addDays(today, 1 - BEHIND_DAYS), to: addDays(today, LEAD_DAYS) });
  await log.send(facts, "canvas", new Date().toISOString());
  const titles = facts.map((f) => (f.draft.type === "canvas" ? f.draft.data.title : ""));
  console.log(
    `${String(read.length)} read, ${String(facts.length)} new${titles.length ? `: ${titles.join(", ")}` : ""}`,
  );
}

const env = process.env;
const token = env.CANVAS_TOKEN;
if (!token) {
  console.error("CANVAS_TOKEN isn't set");
  process.exit(1);
}
const reach: Reach = { base: env.CANVAS_URL ?? "https://lms.example.edu", token };
const log = new HubLog(env.HUB_URL ?? "http://127.0.0.1:9330", "canvas");
const every = Number(env.CANVAS_EVERY ?? 60) * 60_000;

const run = (): void => {
  once(log, reach).catch((e: unknown) => {
    console.error(`not this time: ${e instanceof Error ? e.message : String(e)}`);
  });
};
run();
const timer = setInterval(run, every);
process.on("SIGTERM", () => {
  clearInterval(timer);
  process.exit(0);
});
