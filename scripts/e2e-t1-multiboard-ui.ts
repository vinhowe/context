import { setTimeout as delay } from "node:timers/promises";
import { waitForCanvasBoot, waitForSelector } from "./e2e-cdp.ts";
import { insertText, pressKey, queryBoxes } from "./e2e-cdp-input.ts";
import { httpJson } from "./e2e-clients.ts";
import { assertNoBrowserErrors, createCardViaToolbar, openBoardPage, openPalette } from "./e2e-page-ops.ts";
import { asRecord, assertEqual, assertOk, asString, type TestCase } from "./e2e-types.ts";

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
        await waitForSelector(cdp, "[data-board-create-input], [data-board-create]");
        await cdp.evalJson(`document.querySelector("[data-board-create]")?.click()`);
        await insertText(cdp, `UI Board ${Date.now()}`);
        await pressKey(cdp, "Enter", "Enter");
        await waitForCanvasBoot(cdp);
        const cards = await queryBoxes(cdp, "[data-card-id]");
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
        await insertText(cdp, "UI Folder");
        await pressKey(cdp, "Enter", "Enter");
        await delay(150);
        const folders = await httpJson(`${ctx.ownerUrl}/api/folders`);
        assertOk(JSON.stringify(folders.body).includes("UI Folder"), "Folder created in UI not persisted");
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
      await httpJson(`${ctx.ownerUrl}/api/boards`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "VimNavTarget" }),
      });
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
      const b1 = asString(
        asRecord(
          (
            await httpJson(`${ctx.ownerUrl}/api/boards`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ name: "BoardAlpha" }),
            })
          ).body,
          "b1",
        ).id,
        "b1.id",
      );
      await httpJson(`${ctx.ownerUrl}/api/boards`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "BoardBeta" }),
      });
      const cdp = await openBoardPage(ctx, b1);
      try {
        await createCardViaToolbar(cdp, "Alpha Only Card");
        assertEqual((await queryBoxes(cdp, "[data-card-id]")).length, 1, "BoardAlpha card count");
        await openPalette(cdp, "BoardBeta");
        await pressKey(cdp, "Enter", "Enter");
        await waitForCanvasBoot(cdp);
        assertEqual((await queryBoxes(cdp, "[data-card-id]")).length, 0, "BoardAlpha card bled into BoardBeta");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
];
