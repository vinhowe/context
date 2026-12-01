import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  type ActiveAgentTurn,
  dismissAgentTurn,
  extractAgentTurnFromSyncMsg,
  notifyAgentTurnCommitted,
  subscribeAgentTurn,
  undoActiveAgentTurn,
} from "./agent-turn-state.ts";
import { resetCanvasHostConfig, setCanvasHostConfig } from "./host-config.ts";

void describe("agent-turn-state", () => {
  afterEach(() => {
    dismissAgentTurn();
    resetCanvasHostConfig();
  });

  void it("extracts agent_turn from committed and text_update messages and ignores others", () => {
    assert.deepEqual(
      extractAgentTurnFromSyncMsg(
        JSON.stringify({ type: "committed", server_seq: 4, ops: [{}, {}], agent_turn: "turn-1" }),
      ),
      { turnId: "turn-1", opCount: 2 },
    );
    assert.deepEqual(
      extractAgentTurnFromSyncMsg(JSON.stringify({ type: "text_update", update_b64: "AA==", agent_turn: "turn-1" })),
      { turnId: "turn-1", opCount: 1 },
    );
    assert.equal(extractAgentTurnFromSyncMsg(JSON.stringify({ type: "committed", ops: [{}], agent_turn: null })), null);
    assert.equal(extractAgentTurnFromSyncMsg(JSON.stringify({ type: "peer_presence", peers: [] })), null);
  });

  void it("coalesces streamed ops for the same turnId and calls owner undo endpoint cleanly", async () => {
    setCanvasHostConfig({ apiBaseUrl: "/canvas-proxy" });
    let latest: ActiveAgentTurn | null = null;
    const unsub = subscribeAgentTurn((next) => (latest = next));

    notifyAgentTurnCommitted("home", "turn-9", 2);
    notifyAgentTurnCommitted("home", "turn-9", 1);
    assert.deepEqual(latest, { boardId: "home", turnId: "turn-9", opCount: 3, undoing: false });

    const calls: { url: string; body: string }[] = [];
    const ok = await undoActiveAgentTurn((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const body = typeof init?.body === "string" ? init.body : "";
      calls.push({ url, body });
      return Promise.resolve(
        new Response(JSON.stringify({ board_id: "home", agent_turn: "turn-9", server_seq: 10 }), { status: 200 }),
      );
    });
    assert.equal(ok, true);
    assert.equal(latest, null);
    assert.deepEqual(calls, [
      { url: "/canvas-proxy/api/boards/home/undo-agent-turn", body: JSON.stringify({ agent_turn: "turn-9" }) },
    ]);
    unsub();
  });
});
