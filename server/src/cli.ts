// Minimal test client: drives the server over WebSocket without the overlay.
//   pnpm --filter @note-agent/server cli "check off groceries"
//   pnpm --filter @note-agent/server cli --list
import { WebSocket } from "ws";
import type { ClientMessage, ServerMessage } from "@note-agent/shared";
import { config } from "./config.js";
import { frameText } from "./narrow.js";

// Optional "--note <vault-relative-path>" targets a specific note (default: today).
const argv = process.argv.slice(2);
let notePath: string | undefined;
const noteIdx = argv.indexOf("--note");
if (noteIdx !== -1) {
  notePath = argv[noteIdx + 1];
  argv.splice(noteIdx, 2);
}
// "--retry <runId> <feedback>" resets the note to baseline and re-runs the same thread.
let retryId: string | undefined;
const retryIdx = argv.indexOf("--retry");
if (retryIdx !== -1) {
  retryId = argv[retryIdx + 1];
  argv.splice(retryIdx, 2);
}
// "--followup <runId> <text>" continues a session additively (same thread).
let followUpId: string | undefined;
const fuIdx = argv.indexOf("--followup");
if (fuIdx !== -1) {
  followUpId = argv[fuIdx + 1];
  argv.splice(fuIdx, 2);
}
// "--confirm <runId>" confirms a pending action.
let confirmId: string | undefined;
const cIdx = argv.indexOf("--confirm");
if (cIdx !== -1) {
  confirmId = argv[cIdx + 1];
  argv.splice(cIdx, 2);
}
const arg = argv.join(" ").trim();
const ws = new WebSocket(`ws://127.0.0.1:${config.port}`);

function sendMsg(m: ClientMessage) {
  ws.send(JSON.stringify(m));
}

ws.on("open", () => {
  if (confirmId) {
    console.log(`> confirm ${confirmId}`);
    sendMsg({ type: "confirmAction", runId: confirmId });
  } else if (retryId) {
    console.log(`> retry ${retryId}: ${arg}`);
    sendMsg({ type: "retry", runId: retryId, feedback: arg });
  } else if (followUpId) {
    console.log(`> follow-up ${followUpId}: ${arg}`);
    sendMsg({ type: "followUp", runId: followUpId, text: arg });
  } else if (!arg || arg === "--list") {
    sendMsg({ type: "listRuns", limit: 20 });
  } else {
    console.log(`> submitting: ${arg}${notePath ? ` (note: ${notePath})` : ""}`);
    sendMsg({
      type: "submit",
      text: arg,
      target: notePath ? { kind: "path", path: notePath } : undefined,
    });
  }
});

// The messages this client prints; everything else is for richer surfaces.
const SHOWN = ["runs.list", "run.started", "run.event", "run.updated", "run.error", "note.dirty"] as const;
type Shown = Extract<ServerMessage, { type: (typeof SHOWN)[number] }>;
const isShown = (m: ServerMessage): m is Shown => (SHOWN as readonly string[]).includes(m.type);

ws.on("message", (raw) => {
  const msg = JSON.parse(frameText(raw)) as ServerMessage; // a dev client: trusts its own server
  if (!isShown(msg)) return;
  switch (msg.type) {
    case "runs.list":
      for (const r of msg.runs) {
        console.log(`${r.createdAt}  ${r.status.padEnd(8)}  ${r.notePath}`);
        console.log(`   "${r.turns[0]?.text ?? ""}"`);
      }
      if (!arg || arg === "--list") ws.close();
      break;
    case "run.started":
      console.log(`\n[run ${msg.run.id}] started on ${msg.run.notePath}`);
      break;
    case "run.event": {
      const e = msg.event;
      if (e.kind === "user_message") console.log(`\n  🧑 ${e.text}`);
      else if (e.kind === "command")
        console.log(`  $ ${(e.command ?? []).join(" ")}${e.phase === "completed" ? ` (exit ${e.exitCode})` : " …"}`);
      else if (e.kind === "file_change") console.log(`  ✎ ${(e.paths ?? []).join(", ")}`);
      else if (e.kind === "agent_message") console.log(`  🤖 ${e.text}`);
      else if (e.kind === "diff") console.log(`  ⌇ diff:\n${e.text}`);
      else if (e.kind === "info") console.log(`  ℹ ${e.text}`);
      break;
    }
    case "run.updated":
      if (msg.run.status !== "running") {
        console.log(`\n[run ${msg.run.id}] ${msg.run.status}`);
        if (msg.run.billing) {
          const u = msg.run.billing.usage;
          console.log(`  usage: in=${u.inputTokens} cached=${u.cachedInputTokens} out=${u.outputTokens}`);
        }
        if (msg.run.diff) console.log("\n--- diff ---\n" + msg.run.diff);
        ws.close();
      }
      break;
    case "run.error":
      console.error(`  error: ${msg.message}`);
      ws.close();
      break;
    case "note.dirty":
      console.error(`  note dirty: ${msg.notePath}`);
      break;
  }
});

ws.on("error", (e) => {
  console.error("ws error:", e.message);
  process.exit(1);
});
