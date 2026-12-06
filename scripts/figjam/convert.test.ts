import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { convertFigJamDump } from "./convert.ts";
import type { CanvasNodeJson, FigJamDump, UploadedBlob } from "./types.ts";

function findNode(nodes: CanvasNodeJson[], id: string): CanvasNodeJson {
  const found = nodes.find((n) => n.id === id);
  assert.ok(found, `expected node ${id}`);
  return found;
}

void describe("convertFigJamDump", () => {
  void it("maps nested/hidden sections, trapezoid->rect outlines, mixed-size text, and ignores tables/stamps", () => {
    const dump: FigJamDump = {
      title: "Test Board",
      nodes: [
        { id: "1:1", type: "SECTION", name: "Outer", x: 100, y: 200, width: 1000, height: 800 },
        {
          id: "1:2",
          type: "SECTION",
          name: "Hidden Child",
          parentId: "1:1",
          x: 150,
          y: 250,
          width: 400,
          height: 300,
          sectionContentsHidden: true,
        },
        {
          id: "1:3",
          type: "SHAPE_WITH_TEXT",
          parentId: "1:1",
          shapeType: "TRAPEZOID",
          x: 600,
          y: 260,
          width: 180,
          height: 90,
          fills: [],
          strokes: [{ type: "SOLID", color: { r: 0.2, g: 0.4, b: 0.9 } }],
          strokeWeight: 3,
          characters: "Outline box",
        },
        {
          id: "1:4",
          type: "TEXT",
          parentId: "1:1",
          x: 600,
          y: 400,
          width: 320,
          height: 120,
          textSegments: [
            { text: "Big Title\n", fontSize: 36, fontWeight: 700 },
            { text: "Body with ", fontSize: 16 },
            { text: "strike", fontSize: 16, strikethrough: true },
            { text: " and ", fontSize: 16 },
            { text: "paper", fontSize: 16, hyperlink: "https://arxiv.org/abs/1234.5678" },
          ],
        },
        { id: "1:9", type: "TABLE", x: 0, y: 0, width: 200, height: 100 },
        { id: "1:10", type: "INSTANCE", name: "Thumb Stamp", x: 0, y: 0, width: 48, height: 48 },
        { id: "1:11", type: "GROUP", x: 0, y: 0, width: 100, height: 100 },
      ],
    };

    const res = convertFigJamDump(dump, new Map(), new Map());
    assert.equal(res.nodes.length, 4);
    assert.equal(res.stats.ignored_table, 1);
    assert.equal(res.stats.ignored_instance, 1);
    assert.equal(res.stats.skipped_empty_group, 1);

    const hiddenSec = findNode(res.nodes, "fj_1_2");
    assert.equal(hiddenSec.parent, "fj_1_1");
    assert.equal(hiddenSec.kind.is_hidden, true);

    const trap = findNode(res.nodes, "fj_1_3");
    assert.equal((trap.kind.style as Record<string, unknown>).shape, "rect");
    assert.equal((trap.kind.fill as Record<string, number>).a, 0);
    assert.ok((trap.kind.style as Record<string, unknown>).stroke);

    const md = res.cardTexts.find((c) => c.nodeId === "fj_1_4")?.text;
    assert.equal(md, "# Big Title\nBody with ~~strike~~ and [paper](https://arxiv.org/abs/1234.5678)");
  });

  void it("maps highlighter ink, cropped photo media, link unfurls, and straight connectors", () => {
    const dump: FigJamDump = {
      title: "Test Media",
      nodes: [
        {
          id: "1:5",
          type: "HIGHLIGHT",
          x: 150,
          y: 600,
          width: 120,
          height: 20,
          strokeWeight: 24,
          strokes: [{ type: "SOLID", color: { r: 1, g: 0.9, b: 0.2 } }],
          vectorPaths: [{ data: "M 0 10 C 40 0 80 20 120 10" }],
        },
        {
          id: "1:6",
          type: "RECTANGLE",
          x: 300,
          y: 600,
          width: 240,
          height: 180,
          fills: [
            {
              type: "IMAGE",
              imageHash: "img1",
              scaleMode: "CROP",
              imageTransform: [
                [0.5, 0, 0.25],
                [0, 0.6, 0.1],
              ],
            },
          ],
          strokes: [{ type: "SOLID", color: { r: 1, g: 1, b: 1 } }],
          strokeWeight: 6,
        },
        {
          id: "1:7",
          type: "LINK_UNFURL",
          x: 600,
          y: 600,
          width: 300,
          height: 120,
          linkUnfurlData: { url: "https://arxiv.org/abs/1234.5678", title: "Paper", provider: "arXiv" },
        },
        {
          id: "1:8",
          type: "CONNECTOR",
          x: 0,
          y: 0,
          width: 100,
          height: 100,
          connectorLineType: "STRAIGHT",
          connectorStart: { endpointNodeId: "1:6", magnet: "RIGHT" },
          connectorEnd: { endpointNodeId: "1:7", magnet: "LEFT" },
          connectorEndStrokeCap: "ARROW_LINES",
          characters: "leads to",
        },
      ],
    };

    const blobs = new Map<string, UploadedBlob>([["img1", { sha256: "a".repeat(64), mime: "image/png" }]]);
    const favicons = new Map<string, UploadedBlob>([["arxiv.org", { sha256: "b".repeat(64), mime: "image/png" }]]);
    const res = convertFigJamDump(dump, blobs, favicons);

    const hl = findNode(res.nodes, "fj_1_5");
    assert.equal(hl.kind.type, "ink");
    assert.equal((hl.kind.color as Record<string, number>).a, 0.55);
    const pts = hl.kind.points as { dx: number; dy: number; tilt_x: number; tilt_y: number }[];
    const firstPt = pts[0];
    assert.ok(firstPt);
    assert.equal(firstPt.tilt_x, 0);
    assert.equal(firstPt.tilt_y, 0);

    const media = findNode(res.nodes, "fj_1_6");
    assert.equal(media.kind.frame, "photo");
    assert.deepEqual(media.kind.crop, { x: 0.25, y: 0.1, width: 0.5, height: 0.6 });

    const unfurl = findNode(res.nodes, "fj_1_7");
    assert.equal(unfurl.kind.type, "link_unfurl");
    assert.equal(unfurl.kind.favicon_blob, "b".repeat(64));

    const conn = findNode(res.nodes, "fj_1_8");
    assert.equal(conn.kind.routing, "straight");
    assert.equal(conn.kind.label, "leads to");
  });
});
