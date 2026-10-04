import { readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { WebSocketServer, WebSocket, type RawData } from "ws";
import { PROTOCOL_VERSION } from "@note-agent/shared";
import type { ClientMessage, DocumentRequest, ServerMessage } from "@note-agent/shared";
import { config, todayStr } from "./config.js";
import { ensureDailyNote, DAILY_TEMPLATE_REL } from "./daily-note.js";
import { ThreadsLens, isDailyRel, changedOutsideRegion } from "./threads.js";
import { Engine } from "./engine.js";
import { createScheduler } from "./scheduler/factory.js";
import { EmailPoller } from "./email/poller.js";
import { DocumentStore, loadDocumentBindings, stripDocumentActivity } from "./documents.js";
import { DocumentChannel } from "./document-channel.js";
import { readBlocks, putBlock } from "./widgets/time-block.js";
import { gateConfig, recordOpen, recordClose, recordCheckin } from "./gates.js";
import { watchVault } from "./vault-watcher.js";
import { isSelfWrite } from "./self-writes.js";
import { SettleTracker, settleExcluded } from "./settle.js";
import { snapshotMd } from "./scheduler/vault-snapshot.js";
import { diffLines } from "diff";
import { pendingProposals, takeProposal, declineProposal } from "./proposals.js";
import { errorMessage, isRecord, str } from "./narrow.js";
import { detached, isDocumentFrame, parseFrame } from "./inbound.js";

const clients = new Set<WebSocket>();
/** clientIds already processed (insertion-ordered, capped) — resend dedupe. */
const seenClientIds = new Set<string>();

// A notification fired while no overlay was connected (offline / crashed / off the tailnet)
// would otherwise vanish — the run completes and the push reaches no one. Hold undelivered
// notifies (persisted, so a server restart doesn't lose them) and replay them when an overlay
// reconnects, so a brief disconnect never costs you the nudge. Delivery only; whether the
// underlying loop stays open until you ack is the spec's job, not this queue's.
const PENDING_NOTIFIES_PATH = join(config.dataDir, "pending-notifies.json");
let pendingNotifies: ServerMessage[] = loadPendingNotifies();

function loadPendingNotifies(): ServerMessage[] {
  try {
    const arr: unknown = JSON.parse(readFileSync(PENDING_NOTIFIES_PATH, "utf8"));
    return Array.isArray(arr) ? (arr as ServerMessage[]) : []; // our own file (savePendingNotifies)
  } catch {
    return [];
  }
}
function savePendingNotifies(): void {
  void writeFile(PENDING_NOTIFIES_PATH, JSON.stringify(pendingNotifies)).catch(() => undefined);
}

function broadcast(msg: ServerMessage): void {
  const data = JSON.stringify(msg);
  let delivered = false;
  for (const ws of clients) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(data);
      delivered = true;
    }
  }
  if (msg.type === "notify" && !delivered) {
    pendingNotifies.push(msg);
    if (pendingNotifies.length > 100) pendingNotifies = pendingNotifies.slice(-100);
    savePendingNotifies();
  }
}

const engine = new Engine(broadcast);
/** The threads lens (docs/threads.md): deterministic ops on the daily note's `# threads` region. */
const threads = new ThreadsLens();
async function broadcastThreads(): Promise<void> {
  try {
    broadcast({ type: "threads.state", state: await threads.state() });
  } catch (err) {
    console.error("[threads] state failed", err);
  }
}
/** Set in main() once the tracker exists; the /settle/fire route flushes through it. */
let settleRef: SettleTracker | null = null;

// ---- gate HTTP routes -----------------------------------------------------
// Dumb actuators (iOS Shortcuts, browser extensions) speak plain HTTP over the tailnet:
// fetch compiled config, POST open/close events. Shares the WS port so the phone only
// ever needs one address. CORS is open — the tailnet is the perimeter.

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  let raw = "";
  for await (const chunk of req) {
    raw += (chunk as Buffer).toString();
    if (raw.length > 64 * 1024) throw new Error("body too large");
  }
  const body: unknown = raw ? JSON.parse(raw) : {};
  if (body === null) throw new Error("body is null"); // reading a field of it threw here before
  return isRecord(body) ? body : {}; // a JSON primitive has none of the fields routes read
}

async function readRawBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    total += (chunk as Buffer).length;
    if (total > maxBytes) throw new Error("body too large");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

async function handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const path = (req.url ?? "/").split("?")[0];
  const headers = {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
  };
  if (req.method === "OPTIONS") {
    res.writeHead(204, headers).end();
    return;
  }
  try {
    // Voice capture (phone): raw audio body -> local Whisper -> routed exactly like bar
    // input. The response carries the transcript so the actuator can show what it heard.
    if (req.method === "POST" && path === "/capture/voice") {
      const audio = await readRawBody(req, 50 * 1024 * 1024);
      if (audio.length < 1000) throw new Error("no audio");
      const tr = await fetch("http://127.0.0.1:9321/transcribe", { method: "POST", body: audio });
      if (!tr.ok) throw new Error(`transcriber: ${tr.status} ${await tr.text().catch(() => "")}`);
      const { text } = (await tr.json()) as { text: string };
      if (!text.trim()) {
        res.writeHead(200, headers).end(JSON.stringify({ ok: false, error: "heard nothing" }));
        return;
      }
      await engine.submit({ kind: "today" }, text);
      res.writeHead(200, headers).end(JSON.stringify({ ok: true, text }));
      return;
    }
    if (req.method === "GET" && path === "/gate/config") {
      res.writeHead(200, headers).end(JSON.stringify(await gateConfig()));
      return;
    }
    if (req.method === "POST" && path === "/gate/open") {
      const b = await readBody(req);
      const gate = str(b.gate).trim();
      const warrant = str(b.warrant).trim();
      if (!gate || !warrant) throw new Error("need gate and warrant");
      const r = await recordOpen(
        gate,
        warrant,
        b.pre === undefined ? undefined : Number(b.pre),
        b.plan === undefined ? undefined : Number(b.plan),
      );
      res.writeHead(200, headers).end(JSON.stringify({ ok: true, ...r }));
      return;
    }
    // Manual settle trigger: process hand edits NOW instead of waiting out the quiet
    // window. Body {paths: [...]} ingests those specific notes; empty body flushes
    // whatever is currently dirty.
    if (req.method === "POST" && path === "/settle/fire") {
      const b = await readBody(req);
      const explicit = Array.isArray(b.paths) ? b.paths.map(String).filter((p) => !settleExcluded(p)) : null;
      const fired = explicit?.length ? explicit : (settleRef?.flush() ?? []);
      if (explicit?.length) void engine.fireSettle(explicit);
      res.writeHead(200, headers).end(JSON.stringify({ ok: true, fired }));
      return;
    }
    if (req.method === "POST" && path === "/gate/checkin") {
      const b = await readBody(req);
      const gate = str(b.gate).trim();
      if (!gate || b.state === undefined) throw new Error("need gate and state");
      const recorded = await recordCheckin(gate, Number(b.state), Number(b.more ?? 0));
      res.writeHead(200, headers).end(JSON.stringify({ ok: true, recorded }));
      return;
    }
    if (req.method === "POST" && path === "/gate/close") {
      const b = await readBody(req);
      const gate = str(b.gate).trim();
      if (!gate) throw new Error("need gate");
      const closed = await recordClose(gate, b.post === undefined ? undefined : Number(b.post));
      res.writeHead(200, headers).end(JSON.stringify({ ok: true, closed }));
      return;
    }
    res.writeHead(404, headers).end(JSON.stringify({ ok: false, error: "not found" }));
  } catch (e) {
    res.writeHead(400, headers).end(JSON.stringify({ ok: false, error: errorMessage(e) }));
  }
}

/** The daily note is backend-owned: this process creates today's from `_templates/daily.md`
 *  (startup, every local-day rollover, before every run, on the overlay's "open today"), so no
 *  run, device, or overlay ever has to invent one. */
async function ensureToday(): Promise<void> {
  try {
    const r = await ensureDailyNote();
    if (r.created) console.log(`[daily] created ${r.rel} from ${DAILY_TEMPLATE_REL}`);
  } catch (err) {
    console.error("[daily] ensure failed", err);
  }
}

async function main(): Promise<void> {
  const documents = new DocumentStore({
    vaultDir: config.vaultDir,
    timeZone: config.timezone,
    bindings: await loadDocumentBindings(process.env.NOTE_AGENT_DOCUMENTS),
  });
  const documentChannel = new DocumentChannel(documents);
  await documents.recoverActivity();
  setInterval(() => void documents.recoverActivity(), 60_000).unref();
  await engine.init();

  await ensureToday();
  let lastDay = todayStr();
  setInterval(() => {
    const day = todayStr();
    if (day === lastDay) return;
    lastDay = day;
    void ensureToday();
  }, 60_000);

  const httpServer = createServer((req, res) => void handleHttp(req, res));
  const wss = new WebSocketServer({ server: httpServer });
  httpServer.listen(config.port, () => {
    console.log(`[note-agent] gate HTTP on http://0.0.0.0:${config.port}/gate/*`);
  });
  console.log(`[note-agent] server listening on ws://0.0.0.0:${config.port}`);
  console.log(`[note-agent] vault: ${config.vaultDir}`);
  console.log(`[note-agent] codex home: ${config.codexHome}`);

  // Opt-in for now: the tick loop that fires `wake:` specs. Off unless requested.
  if (process.env.NOTE_AGENT_SCHEDULER) {
    const tickMs = Number(process.env.NOTE_AGENT_TICK_MS ?? 30000);
    createScheduler(engine, tickMs).start();
    console.log(`[note-agent] scheduler: ON (tick ${tickMs}ms)`);
  }

  // Opt-in: drain inbound email from Cloudflare KV and route each message like bar input.
  if (process.env.NOTE_AGENT_EMAIL) {
    void new EmailPoller(engine).start();
  }

  // Hand edits, once settled, become proposals: any watcher event that isn't the
  // system's own write (self-write registry) and isn't a machine-owned region marks the
  // vault dirty; one vault-wide quiet timer later, a settle run drafts intake proposals
  // for the overlay's approval backlog. Base machinery, not a scheduled note.
  const settle = new SettleTracker((paths) => void settleFire(paths));
  settleRef = settle;
  settle.onChange = (state) => broadcast({ type: "settle.state", ...state });
  // Baseline content per note = what the last settle (or startup) saw. Hand edits are
  // measured against it for the overlay's ambient +/− line counts.
  const baseline = await snapshotMd(config.vaultDir);
  function lineDelta(before: string, after: string): { added: number; removed: number } {
    let added = 0;
    let removed = 0;
    for (const part of diffLines(before, after)) {
      const n = part.count ?? 0;
      if (part.added) added += n;
      else if (part.removed) removed += n;
    }
    return { added, removed };
  }
  async function settleFire(paths: string[]): Promise<void> {
    // Re-classify at fire time: a write that looked foreign when the watcher saw it may
    // have been a run's own edit registered moments later (the watcher outruns run
    // completion). Keep only paths whose CURRENT content is not machine-written.
    const hand: string[] = [];
    for (const p of paths) {
      const content = await readFile(join(config.vaultDir, p), "utf8").catch(() => null);
      if (content === null) continue; // deleted since — nothing to intake
      baseline.set(p, content); // next edits are measured from here
      const sha = createHash("sha256").update(content, "utf8").digest("hex");
      if (!isSelfWrite(p, sha)) hand.push(p);
    }
    if (!hand.length) return;
    console.log(`[settle] vault quiet — processing ${hand.length} hand-edited note(s): ${hand.join(", ")}`);
    void engine.fireSettle(hand);
  }
  engine.onProposalsChanged = () => broadcast({ type: "proposals", items: pendingProposals() });

  // Liveness is subscription, not ticking: report note changes (hand edits, sync
  // arrivals, run writes) so open surfaces re-`get`. Consumers dedupe echoes by sha.
  let watcherErrNotified = false;
  watchVault(
    config.vaultDir,
    (relPath, sha) => {
      broadcast({ type: "note.changed", path: relPath, sha });
      void documentChannel.noteChanged(relPath);
      if (settleExcluded(relPath)) return;
      void (async () => {
        const content = await readFile(join(config.vaultDir, relPath), "utf8").catch(() => null);
        if (content === null) return;
        const prev = baseline.get(relPath) ?? "";
        if (isDailyRel(relPath)) {
          // Any change to a daily note (hand, sync, or our own op) may move the thread stack.
          void broadcastThreads();
          // The `# threads` region is machine-owned: a thread op is a self-write, but it must
          // not swallow a hand edit made ABOVE the region since the last baseline — and a
          // hand edit that only touched the region is not intake material either.
          if (isSelfWrite(relPath, sha)) {
            const handEditAbove = changedOutsideRegion(stripDocumentActivity(prev), stripDocumentActivity(content));
            if (!handEditAbove) {
              baseline.set(relPath, content);
              return;
            }
            settle.touch(relPath, lineDelta(prev, content));
            return;
          }
          if (!changedOutsideRegion(stripDocumentActivity(prev), stripDocumentActivity(content))) {
            baseline.set(relPath, content);
            return;
          }
          settle.touch(relPath, lineDelta(prev, content));
          return;
        }
        if (isSelfWrite(relPath, sha)) {
          baseline.set(relPath, content); // machine write: hand edits measure from here
          return;
        }
        settle.touch(relPath, lineDelta(prev, content));
      })();
    },
    (err) => {
      console.error("[watcher] error:", err);
      if (!watcherErrNotified) {
        watcherErrNotified = true;
        engine.systemNotify(`Vault watcher failed (${err.message}) — live note refresh is off until restart.`);
      }
    },
  );
  console.log(`[note-agent] vault watcher + settle pipeline: ON`);

  wss.on("connection", (ws) => {
    documentChannel.connect(ws, (message) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
    });
    // Preserve request order on each connection (notably subscribe/unsubscribe).
    let documentRequests: Promise<void> = Promise.resolve();
    // A connection only becomes a delivery target once it says `hello`. Overlays do; the
    // internal MCP bridge only ever sends `tool_call`. Without this, the bridge (connected
    // during every run that calls notify) would count as "an overlay is connected" and the
    // offline backlog would never trigger.
    ws.on(
      "message",
      detached(async (raw: RawData) => {
        const msg = parseFrame(raw);
        if (!msg) return;
        if (isDocumentFrame(msg)) {
          documentRequests = documentRequests
            .then(() => documentChannel.handle(ws, msg))
            .catch((error: unknown) => console.error("[documents] channel error:", error));
          return;
        }
        // Tool calls from the MCP bridge (internal), not overlay client messages.
        if (msg.type === "tool_call") {
          const result = await engine
            .handleToolCall(msg.runId, msg.tool, msg.args)
            .catch((e: unknown) => ({ ok: false, error: errorMessage(e) }));
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "tool_result", id: msg.id, ok: result.ok, error: result.error }));
          }
          return;
        }
        // Widget channel: a surface reads/writes its note's data through the lens (server owns
        // the vault — single writer). get returns rows; put applies one row and returns the set.
        if (msg.type === "widget.get" || msg.type === "widget.put") {
          try {
            const state = msg.type === "widget.get" ? await readBlocks() : await putBlock(msg.row, msg.base); // base = {sha, row} the surface saw
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: "widget.rows", id: msg.id, app: msg.app, ...state }));
            }
          } catch (e) {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: "widget.rows", id: msg.id, error: errorMessage(e), rows: [] }));
            }
          }
          return;
        }
        // Delivery receipts: ack clientId-tagged captures before handling, and drop
        // resends we've already processed (the overlay re-sends anything unacked after
        // a reconnect — at-least-once delivery, deduped here to exactly-once).
        if ((msg.type === "submit" || msg.type === "followUp") && typeof msg.clientId === "string") {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "ack", clientId: msg.clientId }));
          }
          if (seenClientIds.has(msg.clientId)) return;
          seenClientIds.add(msg.clientId);
          if (seenClientIds.size > 1000) {
            for (const id of seenClientIds) {
              seenClientIds.delete(id);
              if (seenClientIds.size <= 900) break;
            }
          }
        }
        // Thread ops (bar `>` mode): deterministic lens write, correlated reply, then a
        // state broadcast so every surface (pill line, HUD) updates from one push.
        if (msg.type === "thread.op") {
          try {
            const state = await threads.op(msg.op, msg.text);
            send(ws, { type: "thread.result", id: msg.id, state });
            broadcast({ type: "threads.state", state });
          } catch (e) {
            send(ws, { type: "thread.result", id: msg.id, error: errorMessage(e) });
          }
          return;
        }
        // "Open today" from the overlay: ensure the note exists here, hand back its bytes.
        if (msg.type === "open_daily") {
          try {
            const r = await ensureDailyNote();
            if (r.created) console.log(`[daily] created ${r.rel} (open_daily)`);
            send(ws, { type: "daily.ready", path: r.rel, content: r.content, created: r.created });
          } catch (err) {
            console.error("[daily] open_daily failed", err);
          }
          return;
        }
        if (msg.type === "hello") {
          clients.add(ws);
          send(ws, { type: "hello", protocol: PROTOCOL_VERSION });
          send(ws, { type: "runs.list", runs: engine.listRuns() });
          send(ws, { type: "proposals", items: pendingProposals() });
          if (settleRef) send(ws, { type: "settle.state", ...settleRef.state() });
          void threads.state().then(
            (state) => send(ws, { type: "threads.state", state }),
            () => undefined,
          );
          // Replay notifications that fired while no overlay was connected, then clear them.
          if (pendingNotifies.length) {
            for (const m of pendingNotifies) send(ws, m);
            console.log(`[note-agent] replayed ${pendingNotifies.length} missed notification(s)`);
            pendingNotifies = [];
            savePendingNotifies();
          }
          return;
        }
        try {
          await handle(msg);
        } catch (err) {
          console.error("[note-agent] handler error", err);
        }
      }),
    );

    ws.on("close", () => {
      clients.delete(ws);
      documentChannel.disconnect(ws);
    });
    ws.on("error", () => {
      clients.delete(ws);
      documentChannel.disconnect(ws);
    });
  });
}

async function handle(
  msg: Exclude<ClientMessage, DocumentRequest | { type: "thread.op" | "open_daily" }>,
): Promise<void> {
  switch (msg.type) {
    case "hello":
      return;
    case "submit":
      await engine.submit(msg.target ?? { kind: "today" }, msg.text, msg.images);
      return;
    case "followUp":
      await engine.followUp(msg.runId, msg.text);
      return;
    case "confirmAction":
      await engine.confirmAction(msg.runId);
      return;
    case "retry":
      await engine.retry(msg.runId, msg.feedback);
      return;
    case "revert":
      await engine.revert(msg.runId);
      return;
    case "cancel":
      engine.cancel(msg.runId);
      return;
    case "listRuns":
      broadcast({ type: "runs.list", runs: engine.listRuns(msg.limit) });
      return;
    case "proposal.approve": {
      const p = takeProposal(msg.id);
      broadcast({ type: "proposals", items: pendingProposals() });
      if (p) await engine.applyProposal(p); // fresh application — the intent, not a diff
      return;
    }
    case "proposal.decline":
      declineProposal(msg.id); // stays listed as dismissed until expiry; never re-proposed
      broadcast({ type: "proposals", items: pendingProposals() });
      return;
    case "settle.flush":
      settleRef?.flush(); // ⌘P: process hand edits now
      return;
  }
}

function send(ws: WebSocket, msg: ServerMessage): void {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

main().catch((err: unknown) => {
  console.error("[note-agent] fatal", err);
  process.exit(1);
});
