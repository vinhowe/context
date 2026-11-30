import { setTimeout as delay } from "node:timers/promises";
import { waitForCondition, waitForSelector } from "./e2e-cdp.ts";
import { CDP_MOD, clickAt, dragMouse, pressKey } from "./e2e-cdp-input.ts";
import { queryInspectCards, queryInspectSections, waitForInspectSection } from "./e2e-inspect.ts";
import {
  assertNoBrowserErrors,
  createCardViaToolbar,
  openBoardPage,
  openPalette,
  selectBoxCenter,
} from "./e2e-page-ops.ts";
import { assertEqual, assertOk, type TestCase } from "./e2e-types.ts";

export const TIER2_3C_ALIGN: TestCase[] = [
  {
    id: "F12-T2-1",
    tier: 2,
    features: ["F12"],
    title: "With 0 or 1 node selected, Align actions are disabled in Command Palette",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f12-one-${Date.now()}`);
      try {
        const c1 = await createCardViaToolbar(cdp, "Single");
        await selectBoxCenter(cdp, c1);
        await openPalette(cdp, "Align Left");
        const disabled = await cdp.evalJson<string | null>(
          `document.querySelector('[data-palette-item][data-palette-highlighted="true"]')?.getAttribute("aria-disabled") ?? null`,
        );
        assertEqual(disabled, "true", "Align Left must be disabled for 1 node");
        await pressKey(cdp, "Escape", "Escape");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F12-T2-2",
    tier: 2,
    features: ["F12"],
    title: "With 2 nodes selected, Distribute actions are disabled (requires >= 3)",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f12-two-${Date.now()}`);
      try {
        const c1 = await createCardViaToolbar(cdp, "TwoA");
        await dragMouse(cdp, [
          { x: c1.left + c1.width * 0.5, y: c1.top + c1.height * 0.5 },
          { x: c1.left + c1.width * 0.5 - 160, y: c1.top + c1.height * 0.5 },
        ]);
        await createCardViaToolbar(cdp, "TwoB");
        const boxes = await queryInspectCards(cdp);
        if (!boxes[0] || !boxes[1]) throw new Error("Missing 2 cards");
        await selectBoxCenter(cdp, boxes[0]);
        await selectBoxCenter(cdp, boxes[1], CDP_MOD.SHIFT);
        await openPalette(cdp, "Distribute");
        const disabled = await cdp.evalJson<string | null>(
          `document.querySelector('[data-palette-item][data-palette-highlighted="true"]')?.getAttribute("aria-disabled") ?? null`,
        );
        assertEqual(disabled, "true", "Distribute must be disabled for 2 nodes");
        await pressKey(cdp, "Escape", "Escape");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F12-T2-3",
    tier: 2,
    features: ["F12"],
    title: "Aligning heterogeneous node kinds uses canonical effective_node_bounds",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f12-hetero-${Date.now()}`);
      try {
        const card = await createCardViaToolbar(cdp, "HeteroCard");
        await dragMouse(cdp, [
          { x: card.left + card.width * 0.5, y: card.top + card.height * 0.5 },
          { x: 180, y: 200 },
        ]);
        await pressKey(cdp, "S", "KeyS", CDP_MOD.SHIFT);
        await dragMouse(cdp, [
          { x: 480, y: 150 },
          { x: 740, y: 360 },
        ]);
        await waitForInspectSection(cdp);
        await pressKey(cdp, "a", "KeyA", CDP_MOD.CTRL);
        await waitForSelector(cdp, '[data-selection-action="align_left"]');
        await cdp.evalJson(`document.querySelector('[data-selection-action="align_left"]')?.click()`);
        await waitForCondition(async () => {
          const cAfter = (await queryInspectCards(cdp))[0];
          const sAfter = (await queryInspectSections(cdp))[0];
          return cAfter !== undefined && sAfter !== undefined && Math.abs(cAfter.left - sAfter.left) <= 3;
        }, "Card and Section aligned on left edge");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F12-T2-4",
    tier: 2,
    features: ["F12"],
    title: "Aligning a Group translates all children together without detaching them",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f12-grp-${Date.now()}`);
      try {
        const c1 = await createCardViaToolbar(cdp, "GA");
        await dragMouse(cdp, [
          { x: c1.left + c1.width * 0.5, y: c1.top + c1.height * 0.5 },
          { x: c1.left + c1.width * 0.5 - 180, y: c1.top + c1.height * 0.5 },
        ]);
        await createCardViaToolbar(cdp, "GB");
        const boxes = await queryInspectCards(cdp);
        if (!boxes[0] || !boxes[1]) throw new Error("Missing group cards");
        await selectBoxCenter(cdp, boxes[0]);
        await selectBoxCenter(cdp, boxes[1], CDP_MOD.SHIFT);
        await cdp.evalJson(`document.querySelector('[data-selection-action="group"]')?.click()`);
        await delay(80);
        await clickAt(cdp, 40, 140);
        const c3 = await createCardViaToolbar(cdp, "ExternalAnchor");
        await selectBoxCenter(cdp, boxes[0]);
        await selectBoxCenter(cdp, c3, CDP_MOD.SHIFT);
        await waitForSelector(cdp, '[data-selection-action="align_left"]');
        await cdp.evalJson(`document.querySelector('[data-selection-action="align_left"]')?.click()`);
        await delay(100);
        await clickAt(cdp, 40, 140);
        const firstCard = (await queryInspectCards(cdp))[0] ?? c1;
        await clickAt(cdp, firstCard.left + 40, firstCard.top + 20);
        await waitForSelector(cdp, '[data-selection-action="ungroup"]');
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F12-T2-5",
    tier: 2,
    features: ["F12"],
    title: "Distributing overlapping nodes produces finite non-corrupted spacing",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f12-overlap-${Date.now()}`);
      try {
        for (let i = 0; i < 3; i++) await createCardViaToolbar(cdp, `Stack${i}`);
        await pressKey(cdp, "a", "KeyA", CDP_MOD.CTRL);
        await waitForSelector(cdp, '[data-selection-action="distribute_horizontal"]');
        await cdp.evalJson(`document.querySelector('[data-selection-action="distribute_horizontal"]')?.click()`);
        await delay(100);
        const after = await queryInspectCards(cdp);
        assertOk(
          after.every((b) => Number.isFinite(b.left) && b.width > 10),
          "Corrupted bounds after distribute",
        );
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
];
