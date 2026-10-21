// The threads gateway's HTTP side: the only thing of the threads system on the open internet
// (Tailscale Funnel), so it does as little as a Claude Code hook needs and nothing else. With a
// machine's token: find or make a thread and go there (POST /go), or be in one (POST /focus), and
// say a session is waiting on you there, or not any more (POST /wait); and, for a session with no
// thread, the recent ones to choose from (POST /recent).
// It never answers with anything written, only thread titles and ids. Without a token: the
// hook's own files, to install it (they hold no secrets). When the hub can't be reached it says
// so (502), and the hook keeps its focus to send later.
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import { newId } from "../shared/ids";
import { titleOf } from "../shared/model";
import { answered, focusFacts, go } from "./go";
import type { HubLog } from "./log";
import { offered } from "./recent";
import { readFocus, readGo, readSession, readWait, whenSaid } from "./requests";
import { machineOf } from "./tokens";

const MAX_BODY = 16 * 1024;
const CLIENT_FILES = new Set([
  "install.sh",
  "hook.ts",
  "answer.ts",
  "convo.ts",
  "unthreaded.ts",
  "choose.ts",
  "held.ts",
  "lineage.ts",
  "wait.ts",
  "prompt.ts",
  "common.ts",
  "setup.ts",
  "set-url.sh",
]);

export interface GatewayOptions {
  log: HubLog;
  tokens: string;
  /** Where the hook's files are (client/). */
  clientDir: string;
  /** The gateway's address as the internet sees it (install.sh fetches the rest from there). */
  publicUrl: string;
  say?: (line: string) => void;
}

function json(res: ServerResponse, code: number, body: unknown): void {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

/** The request's JSON; undefined if it's too big or isn't JSON. */
async function readBody(req: IncomingMessage): Promise<unknown> {
  let size = 0;
  const parts: Buffer[] = [];
  for await (const c of req as AsyncIterable<Buffer>) {
    size += c.length;
    if (size > MAX_BODY) return undefined;
    parts.push(c);
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString("utf8"));
  } catch {
    return undefined;
  }
}

type Answer = (o: GatewayOptions, body: unknown, device: string) => Promise<[number, unknown]>;

const ANSWERS: Partial<Record<string, Answer>> = {
  "/go": async ({ log }, body, device) => {
    const ask = readGo(body);
    if (!ask) return [400, { error: "expected { path, under?, exact?, at? }" }];
    const at = whenSaid(ask.at);
    const r = go(log.model, ask, at);
    if ("ambiguous" in r || "missing" in r) return [200, r];
    await log.send([...answered(log.model, readSession(body), at), ...r.facts], device, new Date(at).toISOString());
    return [200, { thread: r.thread, title: r.title, created: r.created, others: r.others }];
  },
  "/focus": async ({ log }, body, device) => {
    const ask = readFocus(body);
    if (!ask) return [400, { error: "expected { thread, at? }" }];
    const t = log.model.get(ask.thread);
    if (!t || t.deleted) return [200, { gone: true }];
    const at = whenSaid(ask.at);
    const facts = focusFacts(log.model, t.id, at);
    await log.send([...answered(log.model, readSession(body), at), ...facts], device, new Date(at).toISOString());
    return [200, { thread: t.id, title: titleOf(t), already: facts.length === 0 }];
  },
  "/recent": ({ log }) => Promise.resolve([200, { threads: offered(log.model, Date.now()) }]),
  "/wait": async ({ log }, body, device) => {
    const ask = readWait(body);
    if (!ask) return [400, { error: 'expected { thread, session, for: "reply" | "answer" | null, at? }' }];
    const t = log.model.get(ask.thread);
    if (!t || t.deleted) return [200, { gone: true }];
    if (ask.for === null && !log.model.waits.of(ask.session)) return [200, {}];
    const at = new Date(whenSaid(ask.at)).toISOString();
    const data = { from: ask.session, thread: t.id, for: ask.for, at };
    await log.send([{ id: newId(Date.parse(at)), draft: { type: "wait", data } }], device, at);
    return [200, {}];
  },
};

async function handle(o: GatewayOptions, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const path = new URL(req.url ?? "/", "http://gateway").pathname;
  const file = path.slice(1);
  if (req.method === "GET" && CLIENT_FILES.has(file)) {
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
    res.end(readFileSync(join(o.clientDir, file), "utf8").replace("@URL@", o.publicUrl));
    return;
  }
  const answer = req.method === "POST" ? ANSWERS[path] : undefined;
  if (!answer) {
    json(res, 404, { error: "not found" });
    return;
  }
  const machine = machineOf(o.tokens, req.headers.authorization);
  if (!machine) {
    json(res, 401, { error: "unauthorized" });
    return;
  }
  const body = await readBody(req);
  await o.log.pull();
  const [code, out] = await answer(o, body, `claude-${machine}`);
  o.say?.(`${machine} ${path} ${String(code)}`);
  json(res, code, out);
}

/** One request at a time, so each finds the facts the one before it sent. */
export function createGateway(o: GatewayOptions): Server {
  let queue: Promise<void> = Promise.resolve();
  return createServer((req, res) => {
    queue = queue.then(() =>
      handle(o, req, res).catch((e: unknown) => {
        o.say?.(`error: ${e instanceof Error ? e.message : String(e)}`);
        if (!res.headersSent) json(res, 502, { error: "the hub can't be reached" });
      }),
    );
  });
}
