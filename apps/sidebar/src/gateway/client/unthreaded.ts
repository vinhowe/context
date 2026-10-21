// A message in a conversation the hook has no thread for. Before holding it back: the thread the
// conversation chose by name before it was resumed (finding only), then the thread last used in
// its folder, then, if the message is only a number, that one from the list it was shown. Held
// back, it shows the recent threads, numbered.
import { chosen, folderThread, forgetFolder, offer, readChoices } from "./choose.ts";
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

/** In `held`'s thread, if it's still there (and the gateway can be reached). */
async function reach(c: Config, cv: Convo, held: Held | undefined): Promise<Held | "gone" | undefined> {
  if (!held) return undefined;
  const at = now();
  const r = await call(c, "/focus", { thread: held.thread, at, session: cv.session });
  if (!r) return undefined;
  if (r.gone === true) return "gone";
  return { thread: held.thread, title: typeof r.title === "string" ? r.title : held.title, at };
}

async function fromFolder(c: Config, cv: Convo): Promise<Held | undefined> {
  const kept = folderThread(cv.cwd);
  const r = await reach(c, cv, kept);
  if (r === "gone" && kept) forgetFolder(kept.cwd);
  return r === "gone" ? undefined : r;
}

/** Held back, with the recent threads to choose from by number. */
async function heldBack(c: Config, cv: Convo): Promise<Out> {
  const r = await call(c, "/recent", {});
  const choices = readChoices(r?.threads);
  if (!choices.length) return block(`This session isn't in a thread yet, so nothing was sent. ${HOW}`);
  const list = offer(cv.session, choices);
  return block(
    `This session isn't in a thread yet, so nothing was sent. Send a number to choose one:\n${list}\n${HOW}`,
  );
}

export async function unthreaded(c: Config, cv: Convo, prompt: string): Promise<Out> {
  const back = await backTo(c, cv);
  if (back) {
    settle(cv, back);
    return { systemMessage: `Still in: ${back.title}` };
  }
  const folder = await fromFolder(c, cv);
  if (folder) {
    settle(cv, folder);
    return { systemMessage: `In: ${folder.title} (last used in this folder). #name to change.` };
  }
  const picked = await reach(c, cv, chosen(cv.session, prompt));
  if (picked && picked !== "gone") {
    settle(cv, picked);
    return block(`Now in: ${picked.title}. Nothing else was sent.`, true);
  }
  return heldBack(c, cv);
}
