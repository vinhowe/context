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
    expect(sent.map((e) => [e.type, e.data.from, e.data.for])).toEqual([
      ["wait", "S1", "reply"],
      ["wait", "S2", "answer"],
      ["wait", "S2", null],
      ["wait", "S1", null],
      ["back", undefined, undefined],
    ]);
  });
});

describe("a conversation resumed, so with a new session id", () => {
  const transcript = (name: string, lines: object[]) => {
    const file = join(dir, `${name}.jsonl`);
    writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    return file;
  };
  const sayIn = (prompt: string, session: string, transcript_path?: string, env: object = ENV) =>
    answer({ session_id: session, prompt, transcript_path }, { ...ENV, ...env });
  const said = (sessionId: string, content: unknown) => ({ type: "user", sessionId, message: { content } });

  it("keeps the thread it had as the session it was before", async () => {
    await sayIn("#Groceries", "R1");
    const file = transcript("r2", [said("R1", "#Groceries"), said("R1", "milk?"), { type: "user", sessionId: "R2" }]);
    expect(await sayIn("and eggs", "R2", file)).toEqual({});
    expect(await sayIn("and bread", "R2")).toEqual({}); // kept as its own now
  });

  it("keeps the thread the desktop app's conversation had", async () => {
    const app = { CLAUDE_CODE_HOST_SESSION_ID: "local_abc-1" };
    await sayIn("#Garden", "H1", undefined, app);
    expect(await sayIn("weeds", "H2", undefined, app)).toEqual({});
  });

  it("goes back by the #name that went through, finding only", async () => {
    const before = (await hubEvents()).length;
    const file = transcript("q2", [said("Q1", [{ type: "text", text: "#groceries what's left" }]), said("Q1", "ok")]);
    expect(await sayIn("anything else?", "Q2", file)).toEqual({ systemMessage: "Still in: Groceries" });
    expect((await hubEvents()).slice(before).some((e) => e.type === "create")).toBe(false);
  });

  it("is held back when that name finds nothing any more, and nothing is made", async () => {
    const before = (await hubEvents()).length;
    const file = transcript("z2", [said("Z1", "#Zeppelins go"), said("Z1", [{ type: "tool_result", content: "#x" }])]);
    expect((await sayIn("hi", "Z2", file)).decision).toBe("block");
    expect((await hubEvents()).length).toBe(before);
  });
});

describe("a conversation with no thread, without a name typed", () => {
  const sayAt = (prompt: string, session: string, cwd: string) => answer({ session_id: session, prompt, cwd }, ENV);

  it("takes the thread last used in its folder, or a folder around it", async () => {
    await sayAt("#Groceries", "F1", "/w/proj");
    expect(await sayAt("hello", "F2", "/w/proj/sub")).toEqual({
      systemMessage: "In: Groceries (last used in this folder). #name to change.",
    });
  });

  it("never takes home's for a folder inside it", async () => {
    const { homedir } = await import("node:os");
    await sayAt("#Garden", "F3", homedir());
    expect((await sayAt("hello", "F4", join(homedir(), "elsewhere"))).decision).toBe("block");
  });

  it("held back, shows the recent threads numbered; a number alone chooses one", async () => {
    const out = await sayAt("hello", "N1", "/w/none");
    expect(out.reason).toContain("Send a number to choose one:\n1  ");
    const lines = (out.reason ?? "").split("\n").filter((l) => /^\d+ {2}/.test(l));
    const second = lines[1]?.replace(/^\d+ {2}/, "") ?? "";
    expect(await sayAt("2", "N1", "/w/none")).toMatchObject({ reason: `Now in: ${second}. Nothing else was sent.` });
    expect(await sayAt("and this", "N1", "/w/none")).toEqual({});
    const next = await sayAt("hi", "N2", "/w/none"); // the folder's now
    expect(next.systemMessage).toContain(second);
  });

  it("a number with no list shown is an ordinary message, held back", async () => {
    expect((await sayAt("3", "N3", "/w/other")).reason).toContain("Send a number");
  });
});
