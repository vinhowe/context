// The hook, the gateway and a real hub, together: what a session's messages become in the log.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHub, type Hub } from "../../../../hub/src/hub";
import { HubLog } from "./log";
import { createGateway } from "./server";
import { addToken } from "./tokens";

const dir = mkdtempSync(join(tmpdir(), "gateway-"));
process.env.CLAUDE_THREAD_DIR = join(dir, "client");
const { answer } = await import("./client/answer.ts");
const { waitHook } = await import("./client/wait.ts");

let hub: Hub;
let gateway: ReturnType<typeof createGateway>;
let url = "";
const ENV = { CLAUDE_CODE_ENTRYPOINT: "claude-desktop" };

async function hubEvents(): Promise<{ type: string; device: string; data: Record<string, unknown> }[]> {
  const res = await fetch(`http://127.0.0.1:${String(hub.port)}/events`);
  return ((await res.json()) as { events: never[] }).events;
}

const say = (prompt: string, session = "S1") => answer({ session_id: session, prompt }, ENV);

beforeAll(async () => {
  hub = await createHub({ dir: join(dir, "hub"), port: 0, host: "127.0.0.1", log: () => undefined });
  const tokens = join(dir, "tokens.json");
  const token = addToken(tokens, "laptop");
  const log = new HubLog(`http://127.0.0.1:${String(hub.port)}`);
  gateway = createGateway({ log, tokens, clientDir: join(import.meta.dirname, "client"), publicUrl: "x" });
  await new Promise<void>((r) => gateway.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${String((gateway.address() as AddressInfo).port)}`;
  const { writeJson, CONFIG } = await import("./client/common.ts");
  writeJson(CONFIG, { url, token });
});

afterAll(async () => {
  gateway.close();
  await hub.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("a session's messages", () => {
  it("are held back until the session is in a thread", async () => {
    const out = await say("fix the thing");
    expect(out.decision).toBe("block");
    expect(await hubEvents()).toEqual([]);
  });

  it("#name makes the thread and goes there; on its own, nothing else is sent", async () => {
    const out = await say("#Taxes");
    expect(out).toMatchObject({ decision: "block", reason: "A new thread: Taxes. Nothing else was sent." });
    const evs = await hubEvents();
    expect(evs.map((e) => e.type)).toEqual(["create", "open", "task"]);
    expect(evs.every((e) => e.device === "claude-laptop")).toBe(true);
  });

  it("then each message is time in it, said once while you stay", async () => {
    expect(await say("what's due?")).toEqual({});
    expect((await hubEvents()).length).toBe(3);
  });

  it("#/name makes one inside, and the rest of the message goes through", async () => {
    const out = await say("#/receipts sort these");
    expect(out).toEqual({ systemMessage: "A new thread: receipts" });
    const evs = await hubEvents();
    expect(evs.map((e) => e.type).slice(3)).toEqual(["create", "file", "open", "task"]);
  });

  it("another session's message switches you back to its thread's task", async () => {
    await say("#taxes", "S2");
    const before = (await hubEvents()).length;
    await say("and this?", "S1");
    const last = (await hubEvents()).slice(before);
    expect(last.map((e) => e.type)).toEqual(["back"]);
  });

  it("a wrong token is refused, and the gateway serves the hook's files", async () => {
    const res = await fetch(`${url}/go`, { method: "POST", headers: { authorization: "Bearer nope" }, body: "{}" });
    expect(res.status).toBe(401);
    expect(await (await fetch(`${url}/install.sh`)).text()).toContain('url="x"');
    expect((await fetch(`${url}/tokens.json`)).status).toBe(404);
  });

  it("keeps a switch when the gateway can't be reached, and sends it later", async () => {
    const { CONFIG } = await import("./client/common.ts");
    await say("over here", "S2"); // you're in taxes
    const good = readFileSync(CONFIG, "utf8");
    writeFileSync(CONFIG, JSON.stringify({ ...(JSON.parse(good) as object), url: "http://127.0.0.1:1" }));
    expect((await say("#taxes", "S3")).decision).toBe("block"); // can't go anywhere new offline
    expect(await say("offline now")).toEqual({}); // S1, in receipts: kept
    writeFileSync(CONFIG, good);
    const before = (await hubEvents()).length;
    await say("back", "S2");
    const sent = (await hubEvents()).slice(before);
    // The kept switch first (S1's, as of when it was), then S2's own: back to each one's task.
    expect(sent.map((e) => e.type)).toEqual(["back", "back"]);
    expect(sent[0]?.data.task).not.toBe(sent[1]?.data.task);
  });

  it("Claude finishing is a wait; stuck on a permission, then going on, too; your message answers it", async () => {
    const before = (await hubEvents()).length;
    await waitHook({ hook_event_name: "Stop", session_id: "S1" });
    await waitHook({ hook_event_name: "Notification", session_id: "S2", notification_type: "idle_prompt" });
    await waitHook({ hook_event_name: "Notification", session_id: "S2", notification_type: "permission_prompt" });
    await waitHook({ hook_event_name: "PostToolUse", session_id: "S2" });
    await waitHook({ hook_event_name: "PostToolUse", session_id: "S2" }); // not stuck: nothing
    await waitHook({ hook_event_name: "Stop", session_id: "S9" }); // no thread: nothing
    await waitHook({ hook_event_name: "Stop", session_id: "S1", background_tasks: [{ id: "a" }] }); // its agents go on: not waiting
    await say("thanks", "S1");
    const sent = (await hubEvents()).slice(before);
    expect(sent.map((e) => [e.type, e.data.session, e.data.for])).toEqual([
      ["wait", "S1", "reply"],
      ["wait", "S2", "answer"],
      ["wait", "S2", null],
      ["wait", "S1", null],
      ["back", undefined, undefined],
    ]);
  });
});
