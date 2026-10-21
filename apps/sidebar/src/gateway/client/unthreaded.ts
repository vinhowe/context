// A message in a conversation the hook has no thread for: before holding it back, the thread the
// conversation chose by name before it was resumed (finding only).
import { call, type Config } from "./common.ts";
import { block, HOW, settle, type Convo, type Out } from "./convo.ts";
import type { Held } from "./held.ts";
import { lineage } from "./lineage.ts";

const now = () => new Date().toISOString();

/** Back by the last #name of it that went through (a thread renamed since isn't made again). */
async function backTo(c: Config, cv: Convo): Promise<Held | undefined> {
  const ask = lineage(cv.transcript, cv.session).lastGo;
  if (!ask) return undefined;
  const at = now();
  const body = { path: ask.path, under: null, exact: ask.exact, make: false, at, session: cv.session };
  const r = await call(c, "/go", body);
  return r && typeof r.thread === "string" && typeof r.title === "string"
    ? { thread: r.thread, title: r.title, at }
    : undefined;
}

export async function unthreaded(c: Config, cv: Convo): Promise<Out> {
  const back = await backTo(c, cv);
  if (!back) return block(`This session isn't in a thread yet, so nothing was sent. ${HOW}`);
  settle(cv, back);
  return { systemMessage: `Still in: ${back.title}` };
}
