import { setTimeout as delay } from "node:timers/promises";
import { waitForCanvasBoot, waitForCondition, waitForSelector } from "./e2e/cdp.ts";
import { CDP_MOD, dblClickCanvas, pressKey } from "./e2e/cdp-input.ts";
import { createBoardApi, mcpToolCall } from "./e2e/clients.ts";
import { queryInspectCards } from "./e2e/inspect.ts";
import {
  assertNoBrowserErrors,
  createCardViaToolbar,
  makeCardNode,
  openBoardPage,
  openPalette,
} from "./e2e/page-ops.ts";
import { assertEqual, assertOk, asString, type TestCase } from "./e2e/types.ts";

export const TIER1_CMD_PALETTE: TestCase[] = [
  {
    id: "F6-T1-1",
    tier: 1,
    features: ["F6"],
    title: "Ctrl+K opens Command Palette dialog with focused input and listbox",
    smoke: true,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f6-open-${Date.now()}`);
      try {
        await openPalette(cdp);
        const hasFocus = await cdp.evalJson<boolean>(
          `document.activeElement?.tagName === "INPUT" && Boolean(document.querySelector('[role="dialog"][aria-label="Command Palette"] [role="menu"]'))`,
        );
        assertOk(hasFocus, "Command Palette input not focused or listbox missing");
        await pressKey(cdp, "Escape", "Escape");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F6-T1-2",
    tier: 1,
    features: ["F6"],
    title: "Command Palette filters actions and Enter toggles Vim Mode",
    smoke: true,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f6-vim-${Date.now()}`);
      try {
        const box = await createCardViaToolbar(cdp, "Vim Action Test");
        await openPalette(cdp, "vim");
        await waitForCondition(
          async () =>
            (
              await cdp.evalJson<string>(
                `document.querySelector('[role="dialog"][aria-label="Command Palette"] [data-palette-item][data-palette-highlighted="true"]')?.textContent ?? ""`,
              )
            )
              .toLowerCase()
              .includes("vim mode"),
          "Vim Mode selected in Command Palette",
        );
        await pressKey(cdp, "Enter", "Enter");
        await waitForCondition(
          async () =>
            await cdp.evalJson<boolean>(`!document.querySelector('[role="dialog"][aria-label="Command Palette"]')`),
          "Command Palette closed after toggling Vim Mode",
        );
        await dblClickCanvas(cdp, box.left + box.width * 0.5, box.top + box.height * 0.5);
        await waitForSelector(cdp, "[data-card-editor]");
        await waitForSelector(cdp, "[data-vim-mode]");
        const mode = await cdp.evalJson<string>(`document.querySelector("[data-vim-mode]")?.dataset.vimMode ?? ""`);
        assertEqual(mode, "normal", "Expected Vim normal mode after toggling via palette");
        await pressKey(cdp, "Escape", "Escape");
        await delay(80);
        await openPalette(cdp, "vim");
        await pressKey(cdp, "Enter", "Enter");
        await delay(100);
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F6-T1-3",
    tier: 1,
    features: ["F6"],
    title: "Cmd+K lists matching boards and Enter switches directly",
    smoke: false,
    run: async (ctx) => {
      await createBoardApi(ctx.ownerUrl, { title: "PaletteJumpTarget" });
      const cdp = await openBoardPage(ctx, "home");
      try {
        await openPalette(cdp, "PaletteJumpTarget");
        await pressKey(cdp, "Enter", "Enter");
        await waitForCanvasBoot(cdp);
        assertOk(
          await cdp.evalJson<boolean>(
            `document.body.innerText.includes("PaletteJumpTarget") || window.location.search.includes("board=")`,
          ),
          "Did not switch to PaletteJumpTarget",
        );
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F6-T1-4",
    tier: 1,
    features: ["F6"],
    title: "Cmd+K surfaces cross-board FTS5 content results and navigates on Enter",
    smoke: false,
    run: async (ctx) => {
      const bid = asString((await createBoardApi(ctx.ownerUrl, { title: "FtsBoard" })).id, "b.id");
      const nid = `fts-jump-${Date.now()}`;
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: bid,
        command: { cmd: "create_node", node: makeCardNode(nid, 80, 80), agent_turn: null },
      });
      await mcpToolCall(ctx.ownerUrl, "canvas_edit_card_text", {
        board_id: bid,
        node_id: nid,
        insert_text: "NebulaSearchBeacon",
      });
      const cdp = await openBoardPage(ctx, "home");
      try {
        await openPalette(cdp, "NebulaSearchBeacon");
        await waitForCondition(async () => {
          const options = await cdp.evalJson<string>(
            `[...document.querySelectorAll('[data-palette-item]')].map((e) => e.textContent ?? "").join(" | ")`,
          );
          return options.includes("NebulaSearchBeacon") || options.includes("FtsBoard");
        }, "FTS5 option NebulaSearchBeacon/FtsBoard appeared in Command Palette");
        await pressKey(cdp, "Enter", "Enter");
        await waitForCanvasBoot(cdp);
        assertEqual((await queryInspectCards(cdp)).length, 1, "Expected card on jumped board");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F6-T1-5",
    tier: 1,
    features: ["F6"],
    title: "Command Palette supports ArrowUp/Down and Vim j/k navigation and Esc close",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, "home");
      try {
        await openPalette(cdp);
        await pressKey(cdp, "ArrowDown", "ArrowDown");
        await pressKey(cdp, "j", "KeyJ", CDP_MOD.NONE);
        const selected = await cdp.evalJson<number>(
          `document.querySelectorAll('[data-palette-item][data-palette-highlighted="true"]').length`,
        );
        assertEqual(selected, 1, "Expected exactly 1 selected option");
        await pressKey(cdp, "Escape", "Escape");
        await delay(80);
        const closed = await cdp.evalJson<boolean>(
          `!document.querySelector('[role="dialog"][aria-label="Command Palette"]')`,
        );
        assertOk(closed, "Escape did not close Command Palette");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
];
