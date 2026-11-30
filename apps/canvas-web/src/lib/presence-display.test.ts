import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  partitionPresencePeers,
  peerAvatarColor,
  peerInitial,
  peerKindCopyId,
  resolvePeerKind,
  shouldShowPeerKindBadge,
} from "./presence-display.ts";

void describe("presence-display", () => {
  void it("resolves explicit client_kind and falls back to agent/web", () => {
    assert.equal(resolvePeerKind({ client_kind: "ipad", is_agent: false }), "ipad");
    assert.equal(resolvePeerKind({ client_kind: "guest", is_agent: false }), "guest");
    assert.equal(resolvePeerKind({ is_agent: true }), "agent");
    assert.equal(resolvePeerKind({ is_agent: false }), "web");
  });

  void it("extracts uppercase initials and returns null for empty or symbol-only labels", () => {
    assert.equal(peerInitial("muon"), "M");
    assert.equal(peerInitial("  alex chen "), "A");
    assert.equal(peerInitial("3rd-party"), "3");
    assert.equal(peerInitial("   "), null);
    assert.equal(peerInitial("..."), null);
  });

  void it("formats deterministic OKLCH color and maps every ClientKind copy key", () => {
    assert.equal(peerAvatarColor(210), "oklch(0.55 0.15 210)");
    assert.equal(peerKindCopyId("ipad"), "presence.kind_ipad");
    assert.equal(peerKindCopyId("desktop"), "presence.kind_desktop");
    assert.equal(peerKindCopyId("agent"), "presence.kind_agent");
    assert.equal(peerKindCopyId("guest"), "presence.kind_guest");
    assert.equal(peerKindCopyId("web"), "presence.kind_web");
  });

  void it("hides redundant kind badges when display name matches kind label case-insensitively", () => {
    assert.equal(shouldShowPeerKindBadge("muon", "iPad"), true);
    assert.equal(shouldShowPeerKindBadge("iPad", "iPad"), false);
    assert.equal(shouldShowPeerKindBadge("  ipad ", "iPad"), false);
    assert.equal(shouldShowPeerKindBadge("Claude", "Agent"), true);
    assert.equal(shouldShowPeerKindBadge("Alex", ""), false);
  });

  void it("partitions peers into visible bubbles and +N overflow without wasting a slot on +1", () => {
    assert.deepEqual(partitionPresencePeers([]), { visible: [], overflow: [] });
    assert.deepEqual(partitionPresencePeers(["a", "b", "c", "d"], 4), {
      visible: ["a", "b", "c", "d"],
      overflow: [],
    });
    assert.deepEqual(partitionPresencePeers(["a", "b", "c", "d", "e"], 4), {
      visible: ["a", "b", "c"],
      overflow: ["d", "e"],
    });
    assert.deepEqual(partitionPresencePeers(["a", "b", "c"], 2), {
      visible: ["a"],
      overflow: ["b", "c"],
    });
  });
});
