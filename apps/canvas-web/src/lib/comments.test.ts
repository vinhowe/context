import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  authorInitials,
  buildCommentCursorCss,
  type CommentThreadView,
  computeCommentPopoverPosition,
  filterCommentThreads,
  formatRelativeTime,
} from "./comments.ts";

function makeThread(overrides: Partial<CommentThreadView> = {}): CommentThreadView {
  return {
    node_id: "comment-1",
    anchor: { kind: "world", x: 100, y: 120 },
    world_x: 100,
    world_y: 120,
    screen_x: 100,
    screen_y: 120,
    resolved: false,
    resolved_by: null,
    resolved_at_ms: null,
    created_at_ms: 1000,
    updated_at_ms: 1000,
    reply_count: 0,
    messages: [
      {
        id: "msg-1",
        author_id: "alice",
        author_name: "Alice Lin",
        author_hue: 120,
        body: "Tighten the spacing on the header",
        created_at_ms: 1000,
        edited_at_ms: null,
        is_mine: true,
        reactions: [],
      },
    ],
    ...overrides,
  };
}

void describe("comments helpers", () => {
  void it("derives crisp 1-2 character author initials", () => {
    assert.equal(authorInitials("Alice Lin"), "AL");
    assert.equal(authorInitials("iPad Pro 13-inch (M5)"), "IM");
    assert.equal(authorInitials("Vin"), "VI");
    assert.equal(authorInitials("   "), "?");
  });

  void it("formats compact relative timestamps without middots or em dashes", () => {
    const now = 1_700_000_000_000;
    assert.equal(formatRelativeTime(now - 10_000, now), "Just now");
    assert.equal(formatRelativeTime(now - 5 * 60_000, now), "5m");
    assert.equal(formatRelativeTime(now - 3 * 3_600_000, now), "3h");
    assert.equal(formatRelativeTime(now - 2 * 86_400_000, now), "2d");
  });

  void it("filters threads by open/resolved status and search query", () => {
    const open = makeThread({ node_id: "c1", resolved: false });
    const resolved = makeThread({
      node_id: "c2",
      resolved: true,
      messages: [
        {
          id: "msg-2",
          author_id: "bob",
          author_name: "Bob",
          author_hue: 40,
          body: "Done with the icon alignment",
          created_at_ms: 2000,
          edited_at_ms: null,
          is_mine: false,
          reactions: [],
        },
      ],
    });
    assert.deepEqual(
      filterCommentThreads([open, resolved], "open", "").map((t) => t.node_id),
      ["c1"],
    );
    assert.deepEqual(
      filterCommentThreads([open, resolved], "resolved", "").map((t) => t.node_id),
      ["c2"],
    );
    assert.deepEqual(
      filterCommentThreads([open, resolved], "all", "alignment").map((t) => t.node_id),
      ["c2"],
    );
  });

  void it("clamps floating popover inside viewport and flips left near right edge", () => {
    const rightPos = computeCommentPopoverPosition(
      { x: 200, y: 200 },
      { width: 1280, height: 800 },
      { width: 320, height: 280 },
    );
    assert.equal(rightPos.side, "right");
    assert.ok(rightPos.left > 200);

    const flipped = computeCommentPopoverPosition(
      { x: 1180, y: 760 },
      { width: 1280, height: 800 },
      { width: 320, height: 280 },
    );
    assert.equal(flipped.side, "left");
    assert.ok(flipped.left + 320 <= 1280);
    assert.ok(flipped.top + 280 <= 800);
  });

  void it("builds a valid SVG data URL cursor for comment mode", () => {
    const css = buildCommentCursorCss();
    assert.ok(css.startsWith('url("data:image/svg+xml,'));
    assert.ok(css.endsWith("crosshair"));
  });
});
