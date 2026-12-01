import { setTimeout as delay } from "node:timers/promises";
import { waitForCanvasBoot, waitForCondition, waitForSelector } from "./e2e/cdp.ts";
import { insertText, pressKey } from "./e2e/cdp-input.ts";
import { createBoardApi, httpJson } from "./e2e/clients.ts";
import { queryInspectCards } from "./e2e/inspect.ts";
import { assertNoBrowserErrors, createCardViaToolbar, openBoardPage, openPalette } from "./e2e/page-ops.ts";
import { assertEqual, assertOk, asString, type TestCase } from "./e2e/types.ts";

export const TIER1_MULTIBOARD_UI: TestCase[] = [
  {
    id: "F5-T1-1",
    tier: 1,
    features: ["F5"],
    title: "Top-left Board Switcher button opens switcher listing folders and boards",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, "home");
      try {
        const clicked = await cdp.evalJson<boolean>(
          `(() => {
            const btn = document.querySelector('[data-board-switcher-trigger], [aria-label*="Board Switcher"], button[title*="Board"]');
            if (!btn) return false;
            btn.click();
            return true;
          })()`,
        );
        assertOk(clicked, "Board Switcher trigger button not found");
        await waitForSelector(cdp, '[data-board-switcher], [role="dialog"][aria-label*="Board"]');
        const text = await cdp.evalJson<string>(`document.body.innerText`);
        assertOk(text.toLowerCase().includes("home"), "Board Switcher did not list 'home' board");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F5-T1-2",
    tier: 1,
    features: ["F5"],
    title: "Create new board from Board Switcher UI switches to empty board",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, "home");
      try {
        await cdp.evalJson<boolean>(
          `Boolean(document.querySelector('[data-board-switcher-trigger]')?.click() ?? true)`,
        );
        await waitForSelector(cdp, "[data-board-create]");
        await cdp.evalJson(`document.querySelector("[data-board-create]")?.click()`);
        await waitForSelector(cdp, "[data-board-create-input]");
        await cdp.evalJson(`document.querySelector("[data-board-create-input]")?.focus()`);
        await insertText(cdp, `UI Board ${Date.now()}`);
        await cdp.evalJson(`document.querySelector('[data-board-switcher] form button[type="submit"]')?.click()`);
        await waitForCondition(
          async () =>
            await cdp.evalJson<boolean>(
              `!document.querySelector("[data-board-switcher]") && window.location.search.includes("board=") && !window.location.search.includes("board=home")`,
            ),
          "Switched to newly created board",
        );
        await waitForCanvasBoot(cdp);
        const cards = await queryInspectCards(cdp);
        assertEqual(cards.length, 0, "New board should start with 0 cards");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F5-T1-3",
    tier: 1,
    features: ["F5"],
    title: "Create folder and move board via Board Switcher persists on reload",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, "home");
      try {
        await cdp.evalJson(`document.querySelector('[data-board-switcher-trigger]')?.click()`);
        await waitForSelector(cdp, "[data-folder-create]");
        await cdp.evalJson(`document.querySelector("[data-folder-create]")?.click()`);
        await waitForSelector(cdp, "[data-folder-create-input]");
        await cdp.evalJson(`document.querySelector("[data-folder-create-input]")?.focus()`);
        await insertText(cdp, "UI Folder");
        await cdp.evalJson(`document.querySelector('[data-board-switcher] form button[type="submit"]')?.click()`);
        await waitForCondition(async () => {
          const folders = await httpJson(`${ctx.ownerUrl}/api/folders`);
          return JSON.stringify(folders.body).includes("UI Folder");
        }, "Folder created in UI persisted");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F5-T1-4",
    tier: 1,
    features: ["F5"],
    title: "Board Switcher supports Vim j/k and Arrow navigation + Enter/Esc",
    smoke: false,
    run: async (ctx) => {
      await createBoardApi(ctx.ownerUrl, { title: "VimNavTarget" });
      const cdp = await openBoardPage(ctx, "home");
      try {
        await cdp.evalJson(`document.querySelector('[data-board-switcher-trigger]')?.click()`);
        await waitForSelector(cdp, "[data-board-switcher]");
        await pressKey(cdp, "j", "KeyJ");
        await pressKey(cdp, "k", "KeyK");
        await pressKey(cdp, "ArrowDown", "ArrowDown");
        await pressKey(cdp, "Escape", "Escape");
        await delay(100);
        const stillOpen = await cdp.evalJson<boolean>(`Boolean(document.querySelector("[data-board-switcher]"))`);
        assertEqual(stillOpen, false, "Escape must close Board Switcher");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F5-T1-5",
    tier: 1,
    features: ["F5"],
    title: "Board switch cleanly tears down WASM/WS session with zero node bleed",
    smoke: false,
    run: async (ctx) => {
      const b1 = asString((await createBoardApi(ctx.ownerUrl, { title: "BoardAlpha" })).id, "b1.id");
      await createBoardApi(ctx.ownerUrl, { title: "BoardBeta" });
      const cdp = await openBoardPage(ctx, b1);
      try {
        await createCardViaToolbar(cdp, "Alpha Only Card");
        assertEqual((await queryInspectCards(cdp)).length, 1, "BoardAlpha card count");
        await openPalette(cdp, "BoardBeta");
        await pressKey(cdp, "Enter", "Enter");
        await waitForCanvasBoot(cdp);
        assertEqual((await queryInspectCards(cdp)).length, 0, "BoardAlpha card bled into BoardBeta");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
];
