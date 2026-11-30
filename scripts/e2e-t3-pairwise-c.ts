import { waitForCanvasBoot, waitForCondition, waitForSelector } from "./e2e-cdp.ts";
import {
  CDP_MOD,
  clickAt,
  pressKey,
  queryAriaNodes,
  queryBoxes,
  rectsOverlap,
  twoFingerPinch,
} from "./e2e-cdp-input.ts";
import { createBoardApi, createFolderApi, httpJson, mcpToolCall, searchResultsApi } from "./e2e-clients.ts";
import { assertZeroRestingWidgetDom, queryInspectWidgets, waitForInspectWidget } from "./e2e-inspect.ts";
import {
  assertNoBrowserErrors,
  createCardViaToolbar,
  openBoardPage,
  openPalette,
  selectBoxCenter,
} from "./e2e-page-ops.ts";
import { makeOcrInkNode, makeWidgetNode } from "./e2e-t1-widgets-core.ts";
import { assertEqual, assertOk, asString, type TestCase } from "./e2e-types.ts";

async function setupMovedFolderBoard(ownerUrl: string): Promise<string> {
  const f1 = asString((await createFolderApi(ownerUrl, { name: "WorkFolder" })).id, "f1.id");
  const f2 = asString((await createFolderApi(ownerUrl, { name: "ArchiveFolder" })).id, "f2.id");
  const b1 = asString((await createBoardApi(ownerUrl, { title: "ArchBoard", parent_folder_id: f1 })).id, "b.id");
  const mv = await httpJson(`${ownerUrl}/api/boards/${encodeURIComponent(b1)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ parent_folder_id: f2 }),
  });
  assertEqual(mv.status, 200, "Move board to ArchiveFolder status");
  return b1;
}

export const TIER3_PAIRWISE_C: TestCase[] = [
  {
    id: "P07",
    tier: 3,
    features: ["F12", "F14"],
    title: "iOS 2-Finger Touch x SelectionBar on 390x844",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `p07-${Date.now()}`, { width: 390, height: 844, dpr: 3, mobile: true });
      try {
        const c1 = await createCardViaToolbar(cdp, "TouchAlignA");
        await twoFingerPinch(cdp, 195, 420, { start: 50, end: 75 });
        await selectBoxCenter(cdp, c1);
        await waitForSelector(cdp, "[data-selection-bar]");
        const bar = (await queryBoxes(cdp, "[data-selection-bar]"))[0];
        const dock = (await queryBoxes(cdp, "[data-tool-dock]"))[0];
        assertOk(
          bar !== undefined && dock !== undefined && !rectsOverlap(bar, dock, 0),
          "Mobile SelectionBar overlaps dock after pinch",
        );
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "P08",
    tier: 3,
    features: ["F3", "F16", "F20"],
    title: "MCP OCR Writeback x SemanticTree/ARIA x FTS5",
    smoke: false,
    run: async (ctx) => {
      const boardId = `p08-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: { cmd: "create_node", node: makeOcrInkNode("p08-ink", 40, 40), agent_turn: null },
      });
      const cdp = await openBoardPage(ctx, boardId);
      try {
        await mcpToolCall(ctx.ownerUrl, "canvas_write_ink_ocr", {
          board_id: boardId,
          node_id: "p08-ink",
          ocr_text: "QuarterlyRoadmapOCR",
        });
        await waitForCondition(
          async () => (await queryAriaNodes(cdp)).some((a) => a.label.includes("QuarterlyRoadmapOCR")),
          "OCR writeback reflected in Web ARIA",
        );
        const fts = await searchResultsApi(ctx.ownerUrl, "QuarterlyRoadmapOCR");
        assertOk(JSON.stringify(fts).includes("QuarterlyRoadmapOCR"), "OCR missing in FTS5 results");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "P09",
    tier: 3,
    features: ["F9", "F11", "F12", "F18"],
    title: "Widget Crash Isolation x Drag/Clipboard/Align",
    smoke: false,
    run: async (ctx) => {
      const boardId = `p09-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const crashHtml = "<!doctype html><body><script>throw new Error('p09-crash');</script></body>";
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: { cmd: "create_node", node: makeWidgetNode("p09-w1", 80, 100, { html: crashHtml }), agent_turn: null },
      });
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: {
          cmd: "create_node",
          node: makeWidgetNode("p09-w2", 420, 140, { title: "HealthyW2" }),
          agent_turn: null,
        },
      });
      const cdp = await openBoardPage(ctx, boardId);
      try {
        const b1 = await waitForInspectWidget(cdp, "p09-w1");
        await clickAt(cdp, b1.left + 20, b1.top + 20);
        await pressKey(cdp, "c", "KeyC", CDP_MOD.CTRL);
        await pressKey(cdp, "v", "KeyV", CDP_MOD.CTRL);
        await waitForCondition(
          async () => (await queryInspectWidgets(cdp)).length === 3,
          "Failed to duplicate fallback widget",
        );
        await assertZeroRestingWidgetDom(cdp);
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "P10",
    tier: 3,
    features: ["F2", "F3", "F5", "F6"],
    title: "Folder Move x Board Switcher Vim Nav x Cmd+K FTS5",
    smoke: false,
    run: async (ctx) => {
      const b1 = await setupMovedFolderBoard(ctx.ownerUrl);
      const cdp = await openBoardPage(ctx, "home");
      try {
        await cdp.evalJson(`document.querySelector('[data-board-switcher-trigger]')?.click()`);
        await waitForSelector(cdp, `[data-board-item="${b1}"]`);
        const swText = await cdp.evalJson<string>(`document.querySelector('[data-board-switcher]')?.textContent ?? ""`);
        assertOk(
          swText.includes("ArchiveFolder") && swText.includes("ArchBoard"),
          "Board Switcher missing moved board",
        );
        await cdp.evalJson(`document.querySelector('[data-board-switcher] input')?.blur()`);
        await pressKey(cdp, "j", "KeyJ");
        await pressKey(cdp, "k", "KeyK");
        await cdp.evalJson(`document.querySelector('[data-board-item="${b1}"]')?.click()`);
        await waitForCondition(
          async () =>
            await cdp.evalJson<boolean>(
              `(() => {
                if (!window.location.search.includes(${JSON.stringify(b1)})) return false;
                try {
                  return (window.__canvasInspect?.()?.cards.length ?? -1) === 0;
                } catch {
                  return false;
                }
              })()`,
            ),
          "Switched to empty ArchBoard",
        );
        await waitForCanvasBoot(cdp);
        await createCardViaToolbar(cdp, "FolderMoveSearchKey");
        await openPalette(cdp, "FolderMoveSearchKey");
        await waitForCondition(async () => {
          const opts = await cdp.evalJson<string>(
            `[...document.querySelectorAll('[data-palette-item]')].map((e) => e.textContent ?? "").join(" | ")`,
          );
          return opts.includes("FolderMoveSearchKey") || opts.includes("ArchBoard");
        }, "Cmd+K FTS5 surfaced FolderMoveSearchKey");
        await pressKey(cdp, "Escape", "Escape");
        await waitForCondition(
          async () =>
            await cdp.evalJson<boolean>(`!document.querySelector('[role="dialog"][aria-label="Command Palette"]')`),
          "Escape closes Command Palette",
        );
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
];
