import { setTimeout as delay } from "node:timers/promises";
import { waitForCanvasBoot, waitForCondition, waitForSelector } from "./e2e-cdp.ts";
import { dblClickCanvas, insertText, pressKey, queryBoxes } from "./e2e-cdp-input.ts";
import { httpJson } from "./e2e-clients.ts";
import { assertNoBrowserErrors, createCardViaToolbar, openBoardPage } from "./e2e-page-ops.ts";
import { asRecord, assertEqual, assertOk, asString, type TestCase } from "./e2e-types.ts";

export const TIER2_BOARD_SWITCHER: TestCase[] = [
  {
    id: "F5-T2-1",
    tier: 2,
    features: ["F5"],
    title: "Rapidly switching A -> B -> A -> C avoids stale boot races and errors",
    smoke: false,
    run: async (ctx) => {
      const ids: string[] = [];
      for (const name of ["RapidA", "RapidB", "RapidC"]) {
        const res = await httpJson(`${ctx.ownerUrl}/api/boards`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name }),
        });
        ids.push(asString(asRecord(res.body, "b").id, "b.id"));
      }
      const cdp = await openBoardPage(ctx, ids[0] ?? "home");
      try {
        for (const bid of [ids[1], ids[0], ids[2]]) {
          if (!bid) continue;
          await cdp.evalJson(`window.history.pushState({}, "", "/?board=${bid}")`);
          await cdp.evalJson(`document.querySelector('[data-board-switcher-trigger]')?.click()`);
          await waitForSelector(cdp, `[data-board-item="${bid}"]`);
          await cdp.evalJson(`document.querySelector('[data-board-item="${bid}"]')?.click()`);
          await delay(40);
        }
        await waitForCanvasBoot(cdp);
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F5-T2-2",
    tier: 2,
    features: ["F5"],
    title: "Switching boards while CardEditorOverlay is open cleans up editor cleanly",
    smoke: false,
    run: async (ctx) => {
      const b2 = asString(
        asRecord(
          (
            await httpJson(`${ctx.ownerUrl}/api/boards`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ name: "SwitchWhileEdit" }),
            })
          ).body,
          "b",
        ).id,
        "b.id",
      );
      const cdp = await openBoardPage(ctx, "home");
      try {
        const card = await createCardViaToolbar(cdp);
        await dblClickCanvas(cdp, card.left + card.width * 0.5, card.top + card.height * 0.5);
        await waitForSelector(cdp, "[data-card-editor]");
        await cdp.evalJson(`document.querySelector('[data-board-switcher-trigger]')?.click()`);
        await waitForSelector(cdp, `[data-board-item="${b2}"]`);
        await cdp.evalJson(`document.querySelector('[data-board-item="${b2}"]')?.click()`);
        await waitForCanvasBoot(cdp);
        assertEqual((await queryBoxes(cdp, "[data-card-editor]")).length, 0, "Dangling editor after board switch");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F5-T2-3",
    tier: 2,
    features: ["F5"],
    title: "Guest mode hides or disables Board Switcher to pin board scope",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, "home", { guestQuery: true });
      try {
        const hasEnabledSwitcher = await cdp.evalJson<boolean>(
          `(() => {
            const el = document.querySelector('[data-board-switcher-trigger]');
            return Boolean(el && !el.hasAttribute("disabled"));
          })()`,
        );
        assertEqual(hasEnabledSwitcher, false, "Board Switcher must be hidden/disabled in guest mode");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F5-T2-4",
    tier: 2,
    features: ["F5"],
    title: "Deleting currently open board falls back cleanly to home without WS errors",
    smoke: false,
    run: async (ctx) => {
      const bid = asString(
        asRecord(
          (
            await httpJson(`${ctx.ownerUrl}/api/boards`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ name: "DeleteActiveBoard" }),
            })
          ).body,
          "b",
        ).id,
        "b.id",
      );
      const cdp = await openBoardPage(ctx, bid);
      try {
        await cdp.evalJson(`document.querySelector('[data-board-switcher-trigger]')?.click()`);
        await waitForSelector(cdp, `[data-board-delete="${bid}"]`);
        await cdp.evalJson(`document.querySelector('[data-board-delete="${bid}"]')?.click()`);
        await waitForCanvasBoot(cdp);
        assertOk(
          await cdp.evalJson<boolean>(
            `window.location.search.includes("home") || Boolean(document.querySelector('[data-sync-status="online"]'))`,
          ),
          "Failed to fall back cleanly",
        );
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F5-T2-5",
    tier: 2,
    features: ["F5"],
    title: "Empty folder expand/collapse and empty filter state render cleanly",
    smoke: false,
    run: async (ctx) => {
      const fRes = await httpJson(`${ctx.ownerUrl}/api/folders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "EmptyUI Folder" }),
      });
      assertOk(fRes.status === 200 || fRes.status === 201, `Create EmptyUI Folder status=${fRes.status}`);
      const cdp = await openBoardPage(ctx, "home");
      try {
        await cdp.evalJson(`document.querySelector('[data-board-switcher-trigger]')?.click()`);
        await waitForSelector(cdp, "[data-board-switcher]");
        const panelText = await cdp.evalJson<string>(
          `document.querySelector('[data-board-switcher]')?.textContent ?? ""`,
        );
        assertOk(panelText.includes("EmptyUI Folder"), "EmptyUI Folder missing from Board Switcher");
        const toggled = await cdp.evalJson<boolean>(
          `(() => {
            const root = document.querySelector('[data-board-switcher]');
            const btn = [...(root?.querySelectorAll('button, [data-folder-toggle]') ?? [])].find((el) => (el.textContent ?? "").includes("EmptyUI Folder"));
            if (!btn) return false;
            btn.click();
            btn.click();
            return true;
          })()`,
        );
        assertOk(toggled, "EmptyUI Folder expand/collapse control not found");
        await cdp.evalJson(`document.querySelector('[data-board-switcher] input')?.focus()`);
        await insertText(cdp, "zzznonexistentboard999");
        await waitForCondition(
          async () => (await cdp.evalJson<number>(`document.querySelectorAll('[data-board-item]').length`)) === 0,
          "Empty filter state shows 0 board items",
        );
        await pressKey(cdp, "Escape", "Escape");
        await waitForCondition(
          async () => await cdp.evalJson<boolean>(`!document.querySelector('[data-board-switcher]')`),
          "Escape closes Board Switcher",
        );
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
];
