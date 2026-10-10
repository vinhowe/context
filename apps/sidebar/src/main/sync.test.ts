// Two devices and a real hub, in one process.
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHub, type Hub } from "../../../../hub/src/hub";
import { EventLog } from "./store";
import { SyncClient } from "./sync";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f();
});

const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "sync-"));
  cleanup.push(() => rmSync(d, { recursive: true, force: true }));
  return d;
};

async function until(pred: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200 && !pred(); i++) await new Promise((r) => setTimeout(r, 10));
  if (!pred()) throw new Error(`timed out waiting for ${what}`);
}

async function setup() {
  const hubDir = tmp();
  const hub: Hub = await createHub({ dir: hubDir, port: 0, host: "127.0.0.1", log: () => undefined });
  cleanup.push(() => hub.close());
  const url = `ws://127.0.0.1:${hub.port}/sync`;
  const device = (name: string, dir = tmp()) => {
    const log = new EventLog(dir, name);
    const sync = new SyncClient({ url, log, onProblem: (m) => console.warn(m) });
    cleanup.push(() => sync.stop());
    return { log, sync, dir };
  };
  return { hub, hubDir, device };
}

describe("sync", () => {
  it("what one device writes, offline or not, reaches the other; focus is the person's", async () => {
    const { device } = await setup();
    const laptop = device("laptop");
    const phone = device("phone");
    // Written before ever connecting.
    laptop.log.append([
      { type: "create", data: { entry: "T", text: "Thread" } },
      { type: "focus", data: { thread: "T" } },
    ]);
    laptop.sync.start();
    phone.sync.start();
    await until(() => phone.log.model.current?.id === "T", "the phone to be in T");

    phone.log.append([
      { type: "create", data: { entry: "U", text: "Other" } },
      { type: "focus", data: { thread: "U" } },
    ]);
    await until(() => laptop.log.model.current?.id === "U", "the laptop to follow the phone's focus");
    expect(laptop.sync.status.pending).toBe(0);
  });

  it("an edit made offline earlier loses to a later one; every device converges", async () => {
    const { device } = await setup();
    const laptop = device("laptop");
    const phone = device("phone");
    laptop.log.append([{ type: "create", data: { entry: "x", text: "first" } }]);
    laptop.sync.start();
    phone.sync.start();
    await until(() => phone.log.timeline.has(laptop.log.events[0]!.id), "the phone to get x");

    laptop.sync.stop();
    laptop.log.append([{ type: "edit", data: { entry: "x", text: "laptop, offline" } }]);
    await new Promise((r) => setTimeout(r, 5));
    phone.log.append([{ type: "edit", data: { entry: "x", text: "phone, later" } }]);
    await until(() => phone.sync.status.pending === 0, "the phone's edit to reach the hub");
    const waiting = JSON.parse(readFileSync(join(laptop.dir, "sync.json"), "utf8")) as { pending: string[] };
    expect(waiting.pending.length).toBe(1);

    laptop.sync.start();
    await until(
      () => laptop.log.model.get("x")?.text === "phone, later" && phone.log.events.length === 3,
      "convergence",
    );
    expect(phone.log.model.get("x")?.text).toBe("phone, later");
    // And it's all on disk: a fresh load sees the same thing.
    expect(new EventLog(laptop.dir, "laptop").model.get("x")?.text).toBe("phone, later");
  });

  it("screenshots travel with their entries", async () => {
    const { device, hubDir } = await setup();
    const laptop = device("laptop");
    const phone = device("phone");
    const bytes = Buffer.from("pretend png");
    const sha = createHash("sha256").update(bytes).digest("hex");
    writeFileSync(join(laptop.log.assetsDir, `${sha}.png`), bytes);
    laptop.log.append([
      { type: "create", data: { entry: "s", text: "", attachments: [{ kind: "image", sha, ext: "png" }] } },
    ]);
    laptop.sync.start();
    phone.sync.start();
    await until(() => Boolean(phone.log.model.get("s")), "the capture to arrive");
    expect(existsSync(join(hubDir, "assets", `${sha}.png`))).toBe(true);
    expect(readFileSync(join(phone.log.assetsDir, `${sha}.png`)).equals(bytes)).toBe(true);
  });

  it("a hub whose log was started again (a dev hub reset) stops sync and says so; the same log never does", async () => {
    const first = await setup();
    const startedAgain: string[] = [];
    const log = new EventLog(tmp(), "laptop");
    const port = first.hub.port;
    const sync = new SyncClient({
      url: `ws://127.0.0.1:${port}/sync`,
      log,
      onStartedAgain: () => startedAgain.push("!"),
    });
    cleanup.push(() => sync.stop());
    sync.start();
    await until(() => sync.status.state === "online", "online");
    log.append([{ type: "create", data: { entry: "x", text: "before" } }]);
    await until(() => sync.status.pending === 0, "the hub to have it");
    // The same log, after a restart: carries on.
    await first.hub.close();
    const again = await createHub({ dir: first.hubDir, port, host: "127.0.0.1", log: () => undefined });
    cleanup.push(() => again.close());
    sync.kick();
    await until(() => sync.status.state === "online", "online again");
    expect(startedAgain).toEqual([]);
    // Another log on the same port: heard once, and sync stops.
    await again.close();
    const other = await createHub({ dir: tmp(), port, host: "127.0.0.1", log: () => undefined });
    cleanup.push(() => other.close());
    sync.kick();
    await until(() => startedAgain.length === 1, "the new log to be noticed");
    expect(log.events.map((e) => e.data)).toEqual([{ entry: "x", text: "before" }]);
  });
});
